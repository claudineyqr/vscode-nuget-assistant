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
import { installMessageSchema, uninstallMessageSchema } from './security-validation';
import { TaskManager } from './task-manager';

type ShellArg = string | { value: string; quoting: vscode.ShellQuoting };

export class PackageOperationRunner {
  private readonly taskName = 'nuget-assistant';

  public constructor(
    private readonly taskManager: TaskManager,
    private readonly projectFileEditor: ProjectFileEditor,
    private readonly logger: ExtensionLogger,
    private readonly resolveProjectPaths: (message: UninstallMessage) => string[]
  ) {}

  public addPackage(message: unknown, configuredSources: PackageSource[]): void {
    const parsed = parseValidInstallMessage(message, configuredSources);
    if (!parsed) {
      return;
    }
    const projectPaths = this.resolveProjectPaths(parsed);
    if (!projectPaths.length) {
      return;
    }
    const action = parsed.operation ?? 'install';
    for (const projectPath of projectPaths) {
      if (this.canEditProjectFile(projectPath)) {
        this.enqueueSingleProjectFileEdit(projectPath, parsed.packageId, parsed.packageVersion, action);
      } else {
        this.enqueueDotnetAdd(projectPath, parsed, action);
      }
    }
  }

  public addPackages(message: InstallPackagesMessage, configuredSources: PackageSource[]): void {
    if (!Array.isArray(message.packages)) {
      return;
    }
    if (this.getPackageExecutionMode() !== ExecutionMode.ProjectFile) {
      for (const item of message.packages) {
        this.addPackage(item, configuredSources);
      }
      return;
    }

    const batches = new Map<string, InstallMessage[]>();
    for (const raw of message.packages) {
      const parsed = parseValidInstallMessage(raw, configuredSources);
      if (!parsed) {
        continue;
      }
      if (parsed.operation !== 'update') {
        this.addPackage(parsed, configuredSources);
        continue;
      }
      for (const projectPath of this.resolveProjectPaths(parsed)) {
        if (path.extname(projectPath).toLowerCase() !== '.csproj') {
          this.addPackage({ ...parsed, projectPaths: [projectPath] }, configuredSources);
          continue;
        }
        const updates = batches.get(projectPath) ?? [];
        updates.push({ ...parsed, projectPaths: [projectPath] });
        batches.set(projectPath, updates);
      }
    }

    batches.forEach((updates, projectPath) => this.enqueueBatchProjectFileUpdate(projectPath, updates));
  }

  public removePackage(message: unknown): void {
    const parsed = uninstallMessageSchema.safeParse(message);
    if (!parsed.success) {
      return;
    }
    const uninstallMessage: UninstallMessage = {
      command: 'remove-package',
      projectName: parsed.data.projectName ?? '',
      packageId: parsed.data.packageId,
      projectPaths: parsed.data.projectPaths,
    };
    const projectPaths = this.resolveProjectPaths(uninstallMessage);
    if (!projectPaths.length) {
      return;
    }
    for (const projectPath of projectPaths) {
      if (this.canEditProjectFile(projectPath)) {
        this.enqueueSingleProjectFileEdit(projectPath, uninstallMessage.packageId, undefined, 'remove');
      } else {
        const task = this.createTask('remove', ['remove', strongQuote(projectPath), 'package', strongQuote(uninstallMessage.packageId)]);
        this.taskManager.enqueue({ action: 'remove', packageId: uninstallMessage.packageId }, async (runTask) => {
          await runTask(task);
        });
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
    const task = this.createTask('add', [
      'add',
      strongQuote(projectPath),
      'package',
      strongQuote(message.packageId),
      '-v',
      strongQuote(message.packageVersion),
      '-s',
      strongQuote(message.packageSourceUrl),
      '--interactive',
    ]);
    this.taskManager.enqueue({ action, packageId: message.packageId }, async (runTask) => {
      await runTask(task);
    });
  }

  private enqueueSingleProjectFileEdit(
    projectPath: string,
    packageId: string,
    version: string | undefined,
    action: PackageOperationStatus['action']
  ): void {
    this.taskManager.enqueue({ action, packageId }, async (runTask) => {
      const rollback = this.projectFileEditor.apply(projectPath, packageId, version);
      let exitCode: number | undefined;
      try {
        exitCode = await runTask(this.createTask('restore', ['restore', strongQuote(projectPath)]));
      } catch (error) {
        this.rollbackSingle(rollback, projectPath, packageId, undefined);
        throw error;
      }
      if (exitCode !== 0) {
        this.rollbackSingle(rollback, projectPath, packageId, exitCode);
      }
    });
  }

  private rollbackSingle(rollback: () => void, projectPath: string, packageId: string, exitCode: number | undefined): void {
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
  }

  private enqueueBatchProjectFileUpdate(projectPath: string, packages: InstallMessage[]): void {
    const packageIds = packages.map((item) => item.packageId);
    this.taskManager.enqueue(
      { action: 'update', packageId: packageIds[0], packageCount: packageIds.length },
      async (runTask) => {
        const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuget-assistant-restore-'));
        let rollback: (() => void) | undefined;
        try {
          rollback = this.applyBatch(projectPath, packages);
          const firstLog = path.join(logDir, 'restore-1.log');
          const exitCode = await runTask(this.createMsBuildRestoreTask(projectPath, firstLog));
          if (exitCode === 0) {
            return;
          }
          if (exitCode === undefined) {
            this.tryRollbackBatch(rollback, packageIds);
            return;
          }

          const failedIds = findFailedPackageIds(this.readRestoreDiagnostics(firstLog), packageIds);
          if (failedIds.length === 0 || failedIds.length === packageIds.length) {
            this.reportBatchRollbackFailure(rollback, packageIds, exitCode);
            return;
          }
          if (!this.tryRollbackBatch(rollback, packageIds)) {
            return;
          }
          rollback = undefined;

          const remaining = packages.filter((item) => !failedIds.includes(item.packageId));
          let retryRollback: (() => void) | undefined;
          try {
            retryRollback = this.applyBatch(projectPath, remaining);
          } catch (error) {
            vscode.window.showErrorMessage(
              localize('error.restoreBatchOperation', packageIds.join(', '), formatErrorMessage(error))
            );
            return;
          }
          if (!retryRollback) {
            vscode.window.showErrorMessage(
              localize('error.restoreBatchOperation', packageIds.join(', '), localize('error.restoreExitCode', exitCode))
            );
            return;
          }
          rollback = retryRollback;
          const retryExit = await runTask(this.createMsBuildRestoreTask(projectPath, path.join(logDir, 'restore-2.log')));
          if (retryExit === 0) {
            vscode.window.showErrorMessage(
              localize('error.restoreBatchSelectiveRollback', failedIds.join(', '), localize('error.restoreExitCode', exitCode))
            );
          } else if (retryExit === undefined) {
            this.tryRollbackBatch(retryRollback, packageIds);
          } else {
            this.reportBatchRollbackFailure(retryRollback, packageIds, retryExit);
          }
        } catch (error) {
          if (rollback) {
            this.tryRollbackBatch(rollback, packageIds);
          }
          throw error;
        } finally {
          fs.rmSync(logDir, { recursive: true, force: true });
        }
      }
    );
  }

  private applyBatch(projectPath: string, packages: InstallMessage[]): () => void {
    return this.projectFileEditor.applyMany(
      projectPath,
      packages.map(({ packageId, packageVersion }) => ({ packageId, version: packageVersion }))
    );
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

  private reportBatchRollbackFailure(rollback: () => void, packageIds: string[], exitCode: number): void {
    if (this.tryRollbackBatch(rollback, packageIds)) {
      vscode.window.showErrorMessage(
        localize('error.restoreBatchOperation', packageIds.join(', '), localize('error.restoreExitCode', exitCode))
      );
    }
  }
}

function parseValidInstallMessage(message: unknown, configuredSources: PackageSource[]): InstallMessage | undefined {
  const parsed = installMessageSchema.safeParse(message);
  if (!parsed.success) {
    return undefined;
  }
  if (!configuredSources.some((candidate) => candidate.url === parsed.data.packageSourceUrl)) {
    return undefined;
  }
  return {
    command: 'add-package',
    projectName: parsed.data.projectName ?? '',
    packageId: parsed.data.packageId,
    packageVersion: parsed.data.packageVersion,
    packageSourceUrl: parsed.data.packageSourceUrl,
    projectPaths: parsed.data.projectPaths,
    operation: parsed.data.operation ?? 'install',
  };
}

function strongQuote(value: string): { value: string; quoting: vscode.ShellQuoting } {
  return { value, quoting: vscode.ShellQuoting.Strong };
}
