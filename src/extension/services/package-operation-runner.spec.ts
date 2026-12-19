import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { PackageSource } from '../../shared/models/package-source';
import { InstallMessage } from '../../shared/models/ui-message';
import { ExecutionMode } from '../models/execution-mode';
import { ExtensionLogger } from './extension-logger';
import { PackageOperationRunner } from './package-operation-runner';
import { ProjectFileEditor } from './project-file-editor';
import { QueuedOperation, TaskManager } from './task-manager';

describe('PackageOperationRunner', () => {
  const projectPath = path.resolve('workspace', 'demo.csproj');
  const configuredSources: PackageSource[] = [{ name: 'test', url: 'https://packages.example/v3/index.json', authorizationHeader: undefined }];
  const shellQuotingDescriptor = Object.getOwnPropertyDescriptor(vscode, 'ShellQuoting');
  const getConfigurationDescriptor = Object.getOwnPropertyDescriptor(vscode.workspace, 'getConfiguration');

  beforeAll(() => {
    Object.defineProperty(vscode, 'ShellQuoting', { configurable: true, value: { Strong: 1 } });
    Object.defineProperty(vscode.workspace, 'getConfiguration', {
      configurable: true,
      value: jest.fn(() => ({ get: (_key: string, defaultValue: unknown) => defaultValue })),
    });
  });

  afterAll(() => {
    if (shellQuotingDescriptor) {
      Object.defineProperty(vscode, 'ShellQuoting', shellQuotingDescriptor);
    } else {
      delete (vscode as unknown as Record<string, unknown>)['ShellQuoting'];
    }
    if (getConfigurationDescriptor) {
      Object.defineProperty(vscode.workspace, 'getConfiguration', getConfigurationDescriptor);
    } else {
      delete (vscode.workspace as unknown as Record<string, unknown>)['getConfiguration'];
    }
  });

  const makeRunner = (mode: ExecutionMode, targetPath = projectPath) => {
    const rollback = jest.fn();
    const editorApply = jest.fn(() => rollback);
    const editorApplyMany = jest.fn(() => rollback);
    const taskManager = { enqueue: jest.fn() };
    const logger = { log: jest.fn(), logError: jest.fn(), logHandledError: jest.fn() };
    const runner = new PackageOperationRunner(
      taskManager as unknown as TaskManager,
      { apply: editorApply, applyMany: editorApplyMany } as unknown as ProjectFileEditor,
      logger as unknown as ExtensionLogger,
      () => [targetPath]
    );
    jest.spyOn(runner, 'getPackageExecutionMode').mockReturnValue(mode);
    const createTask = jest.spyOn(runner, 'createTask').mockImplementation((command, args) => ({ command, args }) as unknown as vscode.Task);
    return { runner, rollback, editorApply, editorApplyMany, taskManager, logger, createTask };
  };

  const addMessage: InstallMessage = {
    command: 'add-package',
    packageId: 'Contoso.Widget',
    packageVersion: '2.1.0',
    packageSourceUrl: 'https://packages.example/v3/index.json',
    projectName: projectPath,
    operation: 'install',
  };

  const withShowErrorSpy = async (fn: (showErrorMessage: jest.Mock) => Promise<void> | void): Promise<void> => {
    const descriptor = Object.getOwnPropertyDescriptor(vscode.window, 'showErrorMessage');
    const showErrorMessage = jest.fn();
    Object.defineProperty(vscode.window, 'showErrorMessage', { configurable: true, value: showErrorMessage });
    try {
      await fn(showErrorMessage);
    } finally {
      if (descriptor) {
        Object.defineProperty(vscode.window, 'showErrorMessage', descriptor);
      } else {
        delete (vscode.window as unknown as Record<string, unknown>)['showErrorMessage'];
      }
    }
  };

  it('queues every package from a batch message in dotnet mode and ignores non-arrays', () => {
    const { runner, taskManager } = makeRunner(ExecutionMode.Dotnet);
    runner.addPackages({ command: 'add-packages', packages: null as never }, configuredSources);
    expect(taskManager.enqueue).not.toHaveBeenCalled();

    runner.addPackages({
      command: 'add-packages',
      packages: [
        null as never,
        ...['Package1', 'Package2'].map((packageId) => ({ ...addMessage, packageId, packageVersion: '1.0.0', operation: 'update' as const })),
      ],
    }, configuredSources);

    expect(taskManager.enqueue).toHaveBeenCalledTimes(2);
    expect(taskManager.enqueue.mock.calls.map(([op]) => op)).toEqual([
      { action: 'update', packageId: 'Package1' },
      { action: 'update', packageId: 'Package2' },
    ]);
  });

  it('edits the project and schedules restore for installation in project-file mode', async () => {
    const { runner, editorApply, taskManager, createTask } = makeRunner(ExecutionMode.ProjectFile);

    runner.addPackage(addMessage, configuredSources);
    const [operation, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];
    await job(async () => 0);

    expect(editorApply).toHaveBeenCalledWith(projectPath, 'Contoso.Widget', '2.1.0');
    expect(createTask).toHaveBeenCalledWith('restore', expect.any(Array));
    expect(operation).toEqual({ action: 'install', packageId: 'Contoso.Widget' });
  });

  it('batches selected project-file updates and selectively rolls back only diagnosed packages', async () => {
    await withShowErrorSpy(async (showErrorMessage) => {
      const { runner, rollback, editorApplyMany, taskManager } = makeRunner(ExecutionMode.ProjectFile);
      runner.addPackages({
        command: 'add-packages',
        packages: ['Contoso.Widget', 'Fabrikam.Utility'].map((packageId) => ({ ...addMessage, packageId, operation: 'update' })),
      }, configuredSources);

      expect(taskManager.enqueue).toHaveBeenCalledTimes(1);
      expect(taskManager.enqueue.mock.calls[0][0]).toEqual({ action: 'update', packageId: 'Contoso.Widget', packageCount: 2 });

      const [, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];
      let attempt = 0;
      await job(async (task) => {
        attempt += 1;
        const args = (task as unknown as { args: Array<string | { value: string }> }).args;
        const logArg = args.find((arg) => typeof arg !== 'string' && arg.value.startsWith('-flp:')) as { value: string };
        const logPath = logArg.value.slice('-flp:logfile='.length).split(';')[0];
        if (attempt === 1) {
          fs.writeFileSync(logPath, 'Demo.csproj : error NU1101: Unable to find package Contoso.Widget.');
          return 1;
        }
        fs.writeFileSync(logPath, '');
        return 0;
      });

      expect(rollback).toHaveBeenCalledTimes(1);
      expect(editorApplyMany).toHaveBeenNthCalledWith(2, projectPath, [{ packageId: 'Fabrikam.Utility', version: '2.1.0' }]);
      expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Contoso.Widget'));
      expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('other selected updates were restored'));
    });
  });

  it('rolls the complete batch back when a selective retry also fails', async () => {
    await withShowErrorSpy(async (showErrorMessage) => {
      const { runner, rollback, taskManager } = makeRunner(ExecutionMode.ProjectFile);
      runner.addPackages({
        command: 'add-packages',
        packages: ['Contoso.Widget', 'Fabrikam.Utility'].map((packageId) => ({ ...addMessage, packageId, operation: 'update' })),
      }, configuredSources);

      const [, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];
      let attempt = 0;
      await job(async (task) => {
        attempt += 1;
        const args = (task as unknown as { args: Array<string | { value: string }> }).args;
        const logArg = args.find((arg) => typeof arg !== 'string' && arg.value.startsWith('-flp:')) as { value: string };
        const logPath = logArg.value.slice('-flp:logfile='.length).split(';')[0];
        fs.writeFileSync(
          logPath,
          attempt === 1 ? 'Demo.csproj : error NU1101: Unable to find package Contoso.Widget.' : 'error NU1301: Source unavailable.'
        );
        return 1;
      });

      expect(rollback).toHaveBeenCalledTimes(2);
      expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('all project file changes were rolled back'));
    });
  });

  it('rolls back an installation when restore fails and logs rollback errors', async () => {
    await withShowErrorSpy(async (showErrorMessage) => {
      const { runner, rollback, taskManager, logger } = makeRunner(ExecutionMode.ProjectFile);
      runner.addPackage(addMessage, configuredSources);
      await (taskManager.enqueue.mock.calls[0][1] as QueuedOperation)(async () => 1);
      expect(rollback).toHaveBeenCalledTimes(1);
      expect(showErrorMessage).toHaveBeenCalledTimes(1);

      rollback.mockImplementationOnce(() => { throw new Error('rollback failed'); });
      runner.addPackage(addMessage, configuredSources);
      await (taskManager.enqueue.mock.calls[1][1] as QueuedOperation)(async () => 1);
      expect(logger.logError).toHaveBeenCalledWith(expect.stringContaining('rollback failed'));
      expect(showErrorMessage).toHaveBeenCalledTimes(2);
    });
  });

  it('rolls back a cancelled removal without showing a restore error', async () => {
    await withShowErrorSpy(async (showErrorMessage) => {
      const { runner, rollback, editorApply, taskManager } = makeRunner(ExecutionMode.ProjectFile);
      runner.removePackage({ command: 'remove-package', packageId: 'Contoso.Widget', projectName: projectPath });
      const [operation, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];
      await job(async () => undefined);

      expect(editorApply).toHaveBeenCalledWith(projectPath, 'Contoso.Widget', undefined);
      expect(operation).toEqual({ action: 'remove', packageId: 'Contoso.Widget' });
      expect(rollback).toHaveBeenCalledTimes(1);
      expect(showErrorMessage).not.toHaveBeenCalled();
    });
  });

  it('uses dotnet for non-csproj files, dotnet mode, and removal messages, and rejects invalid inputs', () => {
    const { runner, taskManager, createTask } = makeRunner(ExecutionMode.Dotnet);
    runner.addPackage(addMessage, configuredSources);
    const args = createTask.mock.calls[0][1] as Array<string | { value: string }>;
    expect(args.map((arg) => (typeof arg === 'string' ? arg : arg.value))).toEqual(expect.arrayContaining(['add', 'package', 'Contoso.Widget']));

    runner.removePackage({ command: 'remove-package', packageId: 'Contoso.Widget', projectName: projectPath });
    expect(createTask).toHaveBeenCalledWith('remove', expect.arrayContaining([
      'remove', expect.objectContaining({ value: projectPath }), 'package', expect.objectContaining({ value: 'Contoso.Widget' }),
    ]));

    taskManager.enqueue.mockClear();
    for (const bad of [
      { ...addMessage, packageId: '../Contoso.Widget' },
      { ...addMessage, packageSourceUrl: 'https://other.example/v3/index.json' },
      { ...addMessage, packageVersion: 'not a version' },
    ]) {
      runner.addPackage(bad, configuredSources);
    }
    expect(taskManager.enqueue).not.toHaveBeenCalled();

    const vbPath = path.resolve('workspace', 'demo.vbproj');
    const vb = makeRunner(ExecutionMode.ProjectFile, vbPath);
    vb.runner.addPackage({ ...addMessage, projectName: vbPath }, configuredSources);
    expect(vb.createTask).toHaveBeenCalledWith('add', expect.any(Array));
  });

  it('falls back to project-file mode for an invalid configured execution mode', () => {
    const getConfig = vscode.workspace.getConfiguration as jest.Mock;
    getConfig.mockReturnValueOnce({ get: () => 'invalid-mode' });
    const runner = new PackageOperationRunner({} as never, {} as never, {} as never, () => []);
    expect(runner.getPackageExecutionMode()).toBe(ExecutionMode.ProjectFile);
  });

  it('rolls back a single edit when starting the restore task throws', async () => {
    const { runner, rollback, taskManager } = makeRunner(ExecutionMode.ProjectFile);
    runner.addPackage(addMessage, configuredSources);
    const [, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];

    await expect(job(async () => { throw new Error('restore launch failed'); })).rejects.toThrow('restore launch failed');
    expect(rollback).toHaveBeenCalledTimes(1);
  });

  it('reports a batch restore error when applying remaining packages for selective retry throws', async () => {
    await withShowErrorSpy(async (showErrorMessage) => {
      const { runner, rollback, editorApplyMany, taskManager } = makeRunner(ExecutionMode.ProjectFile);
      editorApplyMany
        .mockImplementationOnce(() => rollback)
        .mockImplementationOnce(() => { throw new Error('disk full'); });

      runner.addPackages({
        command: 'add-packages',
        packages: ['Contoso.Widget', 'Fabrikam.Utility'].map((packageId) => ({ ...addMessage, packageId, operation: 'update' })),
      }, configuredSources);

      const [, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];
      await job(async (task) => {
        const args = (task as unknown as { args: Array<string | { value: string }> }).args;
        const logArg = args.find((arg) => typeof arg !== 'string' && arg.value.startsWith('-flp:')) as { value: string };
        fs.writeFileSync(logArg.value.slice('-flp:logfile='.length).split(';')[0], 'Demo.csproj : error NU1101: Unable to find package Contoso.Widget.');
        return 1;
      });

      expect(rollback).toHaveBeenCalledTimes(1);
      expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Contoso.Widget, Fabrikam.Utility'));
      expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('disk full'));
    });
  });

  it.each([
    {
      scenario: 'no package IDs are diagnosed',
      writeLog: (logPath: string) => fs.writeFileSync(logPath, 'Demo.csproj : error NU1301: Service index unavailable.'),
      expectReadLogError: false,
    },
    {
      scenario: 'all packages in the batch are diagnosed',
      writeLog: (logPath: string) =>
        fs.writeFileSync(
          logPath,
          'Demo.csproj : error NU1101: Unable to find package Contoso.Widget.\nDemo.csproj : error NU1101: Unable to find package Fabrikam.Utility.'
        ),
      expectReadLogError: false,
    },
    {
      scenario: 'the diagnostics log is unreadable',
      writeLog: () => undefined,
      expectReadLogError: true,
    },
  ])('performs a full batch rollback without selective retry when $scenario', async ({ writeLog, expectReadLogError }) => {
    await withShowErrorSpy(async (showErrorMessage) => {
      const { runner, rollback, editorApplyMany, taskManager, logger } = makeRunner(ExecutionMode.ProjectFile);
      runner.addPackages({
        command: 'add-packages',
        packages: ['Contoso.Widget', 'Fabrikam.Utility'].map((packageId) => ({ ...addMessage, packageId, operation: 'update' })),
      }, configuredSources);

      const [, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];
      const runTask = jest.fn(async (task: vscode.Task) => {
        const args = (task as unknown as { args: Array<string | { value: string }> }).args;
        const logArg = args.find((arg) => typeof arg !== 'string' && arg.value.startsWith('-flp:')) as { value: string };
        writeLog(logArg.value.slice('-flp:logfile='.length).split(';')[0]);
        return 1;
      });

      await job(runTask);

      expect(runTask).toHaveBeenCalledTimes(1);
      expect(editorApplyMany).toHaveBeenCalledTimes(1);
      expect(rollback).toHaveBeenCalledTimes(1);
      expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('all project file changes were rolled back'));
      if (expectReadLogError) {
        expect(logger.logError).toHaveBeenCalledWith(expect.stringContaining('Could not read the restore diagnostics'));
      }
    });
  });

  it('rolls back a cancelled batch update silently without showing an error toast', async () => {
    await withShowErrorSpy(async (showErrorMessage) => {
      const { runner, rollback, editorApplyMany, taskManager } = makeRunner(ExecutionMode.ProjectFile);
      runner.addPackages({
        command: 'add-packages',
        packages: ['Contoso.Widget', 'Fabrikam.Utility'].map((packageId) => ({ ...addMessage, packageId, operation: 'update' })),
      }, configuredSources);

      const [, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];
      const runTask = jest.fn(async () => undefined);
      await job(runTask);

      expect(runTask).toHaveBeenCalledTimes(1);
      expect(editorApplyMany).toHaveBeenCalledTimes(1);
      expect(rollback).toHaveBeenCalledTimes(1);
      expect(showErrorMessage).not.toHaveBeenCalled();
    });
  });

  it('aborts selective retry when rolling back the failed batch throws', async () => {
    await withShowErrorSpy(async (showErrorMessage) => {
      const { runner, rollback, editorApplyMany, taskManager, logger } = makeRunner(ExecutionMode.ProjectFile);
      rollback.mockImplementationOnce(() => { throw new Error('file locked'); });

      runner.addPackages({
        command: 'add-packages',
        packages: ['Contoso.Widget', 'Fabrikam.Utility'].map((packageId) => ({ ...addMessage, packageId, operation: 'update' })),
      }, configuredSources);

      const [, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];
      const runTask = jest.fn(async (task: vscode.Task) => {
        const args = (task as unknown as { args: Array<string | { value: string }> }).args;
        const logArg = args.find((arg) => typeof arg !== 'string' && arg.value.startsWith('-flp:')) as { value: string };
        fs.writeFileSync(
          logArg.value.slice('-flp:logfile='.length).split(';')[0],
          'Demo.csproj : error NU1101: Unable to find package Contoso.Widget.'
        );
        return 1;
      });

      await job(runTask);

      expect(rollback).toHaveBeenCalledTimes(1);
      expect(editorApplyMany).toHaveBeenCalledTimes(1);
      expect(runTask).toHaveBeenCalledTimes(1);
      expect(logger.logError).toHaveBeenCalledWith(expect.stringContaining('file locked'));
      expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('file locked'));
    });
  });

  it('rolls back the batch and cleans up the temporary log directory when starting restore throws', async () => {
    const { runner, rollback, taskManager } = makeRunner(ExecutionMode.ProjectFile);
    runner.addPackages({
      command: 'add-packages',
      packages: ['Contoso.Widget', 'Fabrikam.Utility'].map((packageId) => ({ ...addMessage, packageId, operation: 'update' })),
    }, configuredSources);

    const [, job] = taskManager.enqueue.mock.calls[0] as [unknown, QueuedOperation];
    let createdLogDir = '';
    await expect(
      job(async (task) => {
        const args = (task as unknown as { args: Array<string | { value: string }> }).args;
        const logArg = args.find((arg) => typeof arg !== 'string' && arg.value.startsWith('-flp:')) as { value: string };
        createdLogDir = path.dirname(logArg.value.slice('-flp:logfile='.length).split(';')[0]);
        expect(fs.existsSync(createdLogDir)).toBe(true);
        throw new Error('batch restore launch failed');
      })
    ).rejects.toThrow('batch restore launch failed');

    expect(rollback).toHaveBeenCalledTimes(1);
    expect(createdLogDir).not.toBe('');
    expect(fs.existsSync(createdLogDir)).toBe(false);
  });
});
