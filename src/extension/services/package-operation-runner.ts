import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { PackageOperationStatus } from '../../shared/models/extension-message';
import { PackageSource } from '../../shared/models/package-source';
import { InstallMessage, InstallPackagesMessage, UninstallMessage } from '../../shared/models/ui-message';
import { formatErrorMessage } from '../../shared/utils/error-message';
import { ExecutionMode } from '../models/execution-mode';
import { ExtensionLogger } from './extension-logger';
import { localize } from './localization';
import { ProjectFileEditor } from './project-file-editor';
import { findFailedPackageIds } from './restore-diagnostics';
import { isRecord, isValidPackageId, isValidPackageVersion, parseHttpUrl } from './security-validation';
import { TaskManager, type TaskPreparation } from './task-manager';

type ShellArg = string | { value: string; quoting: vscode.ShellQuoting };

interface BatchRestoreContext {
  projectPath: string;
  packages: InstallMessage[];
  packageIds: string[];
  logDirectory: string;
}

export class PackageOperationRunner {
  private readonly taskName = 'nuget-assistant';

  public constructor(
    private readonly taskManager: TaskManager,
    private readonly projectFileEditor: ProjectFileEditor,
    private readonly logger: ExtensionLogger,
    private readonly resolveProjectPaths: (message: UninstallMessage) => string[]
  ) {}

  public addPackage(message: InstallMessage, configuredSources: PackageSource[]): void {
    if (!isValidInstallMessage(message, configuredSources)) {
      return;
    }
    const projectPaths = this.resolveProjectPaths(message);
    if (!projectPaths.length) {
      return;
    }
    const action = message.operation ?? 'install';
    for (const projectPath of projectPaths) {
      if (this.canEditProjectFile(projectPath)) {
        this.enqueueSingleProjectFileEdit(projectPath, message.packageId, message.packageVersion, action);
      } else {
        this.enqueueDotnetAdd(projectPath, message, action);
      }
    }
  }

  public addPackages(message: InstallPackagesMessage, configuredSources: PackageSource[]): void {
    if (!Array.isArray(message.packages)) {
      return;
    }
    if (this.getPackageExecutionMode() !== ExecutionMode.ProjectFile) {
      for (const packageMessage of message.packages) {
        if (isRecord(packageMessage)) {
          this.addPackage(packageMessage, configuredSources);
        }
      }
      return;
    }

    const batches = new Map<string, InstallMessage[]>();
    for (const raw of message.packages) {
      if (!isRecord(raw)) {
        continue;
      }
      const installMessage = raw as unknown as InstallMessage;
      if (!isValidInstallMessage(installMessage, configuredSources)) {
        continue;
      }
      if (installMessage.operation !== 'update') {
        this.addPackage(installMessage, configuredSources);
        continue;
      }

      for (const projectPath of this.resolveProjectPaths(installMessage)) {
        if (path.extname(projectPath).toLowerCase() !== '.csproj') {
          this.addPackage({ ...installMessage, projectPaths: [projectPath] }, configuredSources);
          continue;
        }
        const updates = batches.get(projectPath) ?? [];
        updates.push({ ...installMessage, projectPaths: [projectPath] });
        batches.set(projectPath, updates);
      }
    }

    batches.forEach((updates, projectPath) => this.enqueueBatchProjectFileUpdate(projectPath, updates));
  }

  public removePackage(message: UninstallMessage): void {
    if (!isValidPackageId(message.packageId)) {
      return;
    }
    const projectPaths = this.resolveProjectPaths(message);
    if (!projectPaths.length) {
      return;
    }
    for (const projectPath of projectPaths) {
      if (this.canEditProjectFile(projectPath)) {
        this.enqueueSingleProjectFileEdit(projectPath, message.packageId, undefined, 'remove');
      } else {
        this.taskManager.executeTask(
          this.createTask('remove', ['remove', strongQuote(projectPath), 'package', strongQuote(message.packageId)]),
          { action: 'remove', packageId: message.packageId }
        );
      }
    }
  }

  public getPackageExecutionMode(): ExecutionMode {
    const configured = vscode.workspace
      .getConfiguration('nuget-assistant')
      .get<unknown>('packageExecutionMode', ExecutionMode.ProjectFile);
    return Object.values(ExecutionMode).includes(configured as ExecutionMode)
      ? (configured as ExecutionMode)
      : ExecutionMode.ProjectFile;
  }

  public createTask(command: string, args: ShellArg[]): vscode.Task {
    const task = new vscode.Task(
      { type: 'dotnet', task: command },
      vscode.TaskScope.Workspace,
      this.taskName,
      'dotnet',
      new vscode.ShellExecution('dotnet', args)
    );
    task.presentationOptions = {
      reveal: vscode.workspace.getConfiguration('nuget-assistant').get<boolean>('showTaskWindow', false)
        ? vscode.TaskRevealKind.Always
        : vscode.TaskRevealKind.Silent,
      focus: false,
    };
    return task;
  }

  private canEditProjectFile(projectPath: string): boolean {
    return this.getPackageExecutionMode() === ExecutionMode.ProjectFile &&
      path.extname(projectPath).toLowerCase() === '.csproj';
  }

  private enqueueDotnetAdd(projectPath: string, message: InstallMessage, action: PackageOperationStatus['action']): void {
    const args: ShellArg[] = [
      'add',
      strongQuote(projectPath),
      'package',
      strongQuote(message.packageId),
      '-v',
      strongQuote(message.packageVersion),
      '-s',
      strongQuote(message.packageSourceUrl),
      '--interactive',
    ];
    this.taskManager.executeTask(this.createTask('add', args), { action, packageId: message.packageId });
  }

  private enqueueSingleProjectFileEdit(
    projectPath: string,
    packageId: string,
    version: string | undefined,
    action: PackageOperationStatus['action']
  ): void {
    this.taskManager.executeTask(() => {
      const rollback = this.projectFileEditor.apply(projectPath, packageId, version);
      return Promise.resolve({
        task: this.createTask('restore', ['restore', strongQuote(projectPath)]),
        onProcessEnd: (exitCode) => {
          if (exitCode === 0) {
            return;
          }
          let rollbackError: string | undefined;
          try {
            rollback();
          } catch (error) {
            rollbackError = formatErrorMessage(error);
            this.logger.logError(`Rollback failed for ${packageId} in ${projectPath}: ${rollbackError}`);
          }
          if (exitCode !== undefined) {
            vscode.window.showErrorMessage(
              rollbackError
                ? localize('error.restoreRollbackFailed', packageId, rollbackError)
                : localize('error.restorePackageOperation', packageId, localize('error.restoreExitCode', exitCode))
            );
          }
        },
      });
    }, { action, packageId });
  }

  private enqueueBatchProjectFileUpdate(projectPath: string, packages: InstallMessage[]): void {
    const packageIds = packages.map((item) => item.packageId);
    this.taskManager.executeTask(
      () => {
        const context: BatchRestoreContext = {
          projectPath,
          packages,
          packageIds,
          logDirectory: fs.mkdtempSync(path.join(os.tmpdir(), 'nuget-assistant-restore-')),
        };
        let rollback: (() => void) | undefined;
        try {
          rollback = this.projectFileEditor.applyMany(
            projectPath,
            packages.map(({ packageId, packageVersion }) => ({ packageId, version: packageVersion }))
          );
          return Promise.resolve(this.createBatchRestorePreparation(context, rollback, 1));
        } catch (error) {
          if (rollback) {
            this.tryRollbackBatch(rollback, packageIds);
          }
          this.removeRestoreLogs(context.logDirectory, []);
          throw error;
        }
      },
      { action: 'update', packageId: packageIds[0], packageCount: packageIds.length }
    );
  }

  private createBatchRestorePreparation(
    context: BatchRestoreContext,
    rollback: () => void,
    attempt: number
  ): TaskPreparation {
    const logPath = path.join(context.logDirectory, `restore-${attempt}.log`);
    return {
      task: this.createMsBuildRestoreTask(context.projectPath, logPath),
      onProcessEnd: (exitCode): TaskPreparation | void => {
        if (exitCode === 0) {
          this.removeRestoreLogs(context.logDirectory, [logPath]);
          return;
        }
        if (exitCode === undefined) {
          this.tryRollbackBatch(rollback, context.packageIds);
          this.removeRestoreLogs(context.logDirectory, [logPath]);
          return;
        }

        const failedIds = findFailedPackageIds(this.readRestoreDiagnostics(logPath), context.packageIds);
        if (failedIds.length > 0 && failedIds.length < context.packageIds.length) {
          return this.prepareSelectiveRetry(context, failedIds, rollback, exitCode, logPath, attempt + 1);
        }
        this.reportBatchRollbackFailure(rollback, context.packageIds, exitCode, context.logDirectory, [logPath]);
      },
    };
  }

  private prepareSelectiveRetry(
    context: BatchRestoreContext,
    failedPackageIds: string[],
    rollback: () => void,
    originalExitCode: number,
    firstLogPath: string,
    retryAttempt: number
  ): TaskPreparation | void {
    const { projectPath, packages, packageIds, logDirectory } = context;
    if (!this.tryRollbackBatch(rollback, packageIds)) {
      this.removeRestoreLogs(logDirectory, [firstLogPath]);
      return;
    }

    const remaining = packages.filter((item) => !failedPackageIds.includes(item.packageId));
    let retryRollback: (() => void) | undefined;
    try {
      retryRollback = this.projectFileEditor.applyMany(
        projectPath,
        remaining.map(({ packageId, packageVersion }) => ({ packageId, version: packageVersion }))
      );
    } catch (error) {
      this.removeRestoreLogs(logDirectory, [firstLogPath]);
      vscode.window.showErrorMessage(localize('error.restoreBatchOperation', packageIds.join(', '), formatErrorMessage(error)));
      return;
    }

    if (!retryRollback) {
      this.removeRestoreLogs(logDirectory, [firstLogPath]);
      vscode.window.showErrorMessage(
        localize('error.restoreBatchOperation', packageIds.join(', '), localize('error.restoreExitCode', originalExitCode))
      );
      return;
    }

    const retryLogPath = path.join(logDirectory, `restore-${retryAttempt}.log`);
    try {
      return {
        task: this.createMsBuildRestoreTask(projectPath, retryLogPath),
        onProcessEnd: (retryExitCode) => {
          this.removeRestoreLogs(logDirectory, [firstLogPath, retryLogPath]);
          if (retryExitCode === 0) {
            vscode.window.showErrorMessage(
              localize('error.restoreBatchSelectiveRollback', failedPackageIds.join(', '), localize('error.restoreExitCode', originalExitCode))
            );
            return;
          }
          if (retryExitCode === undefined) {
            this.tryRollbackBatch(retryRollback, packageIds);
            return;
          }
          this.reportBatchRollbackFailure(retryRollback, packageIds, retryExitCode);
        },
      };
    } catch (error) {
      this.logger.logHandledError(`Could not prepare the restore retry for ${projectPath}: ${formatErrorMessage(error)}`, error);
      this.reportBatchRollbackFailure(retryRollback, packageIds, originalExitCode, logDirectory, [firstLogPath, retryLogPath]);
    }
  }

  private createMsBuildRestoreTask(projectPath: string, logPath: string): vscode.Task {
    return this.createTask('restore', [
      'msbuild',
      strongQuote(projectPath),
      '-t:Restore',
      strongQuote(`-flp:logfile=${logPath};verbosity=normal;encoding=UTF-8`),
    ]);
  }

  private readRestoreDiagnostics(logPath: string): string {
    try {
      return fs.readFileSync(logPath, 'utf8');
    } catch (error) {
      this.logger.logError(`Could not read the restore diagnostics: ${formatErrorMessage(error)}`);
      return '';
    }
  }

  private tryRollbackBatch(rollback: () => void, packageIds: string[]): boolean {
    try {
      rollback();
      return true;
    } catch (error) {
      const details = formatErrorMessage(error);
      this.logger.logError(`Rollback failed for ${packageIds.join(', ')}: ${details}`);
      vscode.window.showErrorMessage(localize('error.restoreBatchRollbackFailed', packageIds.join(', '), details));
      return false;
    }
  }

  private reportBatchRollbackFailure(
    rollback: () => void,
    packageIds: string[],
    exitCode: number,
    logDirectory?: string,
    logPaths: string[] = []
  ): void {
    if (this.tryRollbackBatch(rollback, packageIds)) {
      vscode.window.showErrorMessage(
        localize('error.restoreBatchOperation', packageIds.join(', '), localize('error.restoreExitCode', exitCode))
      );
    }
    if (logDirectory) {
      this.removeRestoreLogs(logDirectory, logPaths);
    }
  }

  private removeRestoreLogs(logDirectory: string, logPaths: string[]): void {
    for (const logPath of logPaths) {
      try {
        fs.rmSync(logPath, { force: true });
      } catch (error) {
        this.logger.logError(`Could not remove restore log ${logPath}: ${formatErrorMessage(error)}`);
      }
    }
    try {
      fs.rmdirSync(logDirectory);
    } catch {
      // Directory can remain temporarily while a retry log is still present.
    }
  }
}

function isValidInstallMessage(message: InstallMessage, configuredSources: PackageSource[]): boolean {
  return (
    isValidPackageId(message.packageId) &&
    isValidPackageVersion(message.packageVersion) &&
    configuredSources.some((candidate) => candidate.url === message.packageSourceUrl) &&
    parseHttpUrl(message.packageSourceUrl) !== undefined
  );
}

function strongQuote(value: string): { value: string; quoting: vscode.ShellQuoting } {
  return { value, quoting: vscode.ShellQuoting.Strong };
}
