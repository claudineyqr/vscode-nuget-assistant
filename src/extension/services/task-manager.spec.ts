import * as vscode from 'vscode';
import { TaskManager } from './task-manager';

type EndTaskHandler = (event: vscode.TaskEndEvent) => void;
type ProcessEndHandler = (event: { execution: vscode.TaskExecution; exitCode: number | undefined }) => void;
type Listener = { handler: EndTaskHandler; disposable: vscode.Disposable };
type ProcessListener = { handler: ProcessEndHandler; disposable: vscode.Disposable };

describe('TaskManager package operation progress', () => {
  const tasks = vscode.tasks as unknown as {
    executeTask: jest.Mock;
    onDidEndTask: jest.Mock;
    onDidEndTaskProcess?: jest.Mock;
  };
  const processEndSubscription = jest.fn();
  let listeners: Listener[];
  let processListeners: ProcessListener[];
  let executions: Map<vscode.Task, vscode.TaskExecution>;

  beforeEach(() => {
    jest.clearAllMocks();
    if (!tasks.onDidEndTaskProcess) {
      Object.defineProperty(tasks, 'onDidEndTaskProcess', { configurable: true, value: processEndSubscription });
    }
    listeners = [];
    processListeners = [];
    executions = new Map();
    tasks.onDidEndTask.mockImplementation((handler: EndTaskHandler) => {
      const disposable = { dispose: jest.fn() };
      listeners.push({ handler, disposable });
      return disposable;
    });
    (tasks.onDidEndTaskProcess as jest.Mock).mockImplementation((handler: ProcessEndHandler) => {
      const disposable = { dispose: jest.fn() };
      processListeners.push({ handler, disposable });
      return disposable;
    });
    tasks.executeTask.mockImplementation((task: vscode.Task) => {
      const execution = { task } as vscode.TaskExecution;
      executions.set(task, execution);
      return Promise.resolve(execution);
    });
  });

  const run = (task: vscode.Task) => async (runTask: (t: vscode.Task) => Promise<number | undefined>) => {
    await runTask(task);
  };

  it('reports the active package as the queue advances, then signals completion', async () => {
    const progress: unknown[] = [];
    const finished = jest.fn();
    const manager = new TaskManager((operation) => progress.push(operation), finished);
    const firstTask = { name: 'nuget-assistant' } as vscode.Task;
    const secondTask = { name: 'nuget-assistant' } as vscode.Task;

    manager.enqueue({ action: 'update', packageId: 'Package1' }, run(firstTask));
    manager.enqueue({ action: 'remove', packageId: 'Package2' }, run(secondTask));
    await flushPromises();

    expect(progress).toEqual([{ action: 'update', packageId: 'Package1' }]);
    expect(tasks.executeTask).toHaveBeenCalledTimes(1);
    expect(tasks.executeTask).toHaveBeenLastCalledWith(firstTask);

    finishTask(firstTask);
    await flushPromises();

    expect(progress).toEqual([
      { action: 'update', packageId: 'Package1' },
      { action: 'remove', packageId: 'Package2' },
    ]);
    expect(tasks.executeTask).toHaveBeenLastCalledWith(secondTask);
    expect(finished).not.toHaveBeenCalled();

    finishTask(secondTask);
    await flushPromises();

    expect(finished).toHaveBeenCalledTimes(1);
  });

  it('waits for project reload before starting tasks queued during reload', async () => {
    let finishReload: (() => void) | undefined;
    const finished = jest.fn(() => new Promise<void>((resolve) => { finishReload = resolve; }));
    const firstTask = { name: 'nuget-assistant' } as vscode.Task;
    const secondTask = { name: 'nuget-assistant' } as vscode.Task;
    const manager = new TaskManager(jest.fn(), finished);

    manager.enqueue({ action: 'install', packageId: 'Package1' }, run(firstTask));
    await flushPromises();
    finishTask(firstTask);
    await flushPromises();

    expect(finished).toHaveBeenCalledTimes(1);
    expect(tasks.executeTask).toHaveBeenCalledTimes(1);

    manager.enqueue({ action: 'remove', packageId: 'Package2' }, run(secondTask));
    expect(tasks.executeTask).toHaveBeenCalledTimes(1);

    finishReload?.();
    await flushPromises();
    expect(tasks.executeTask).toHaveBeenLastCalledWith(secondTask);

    finishTask(secondTask);
    await flushPromises();
    expect(finished).toHaveBeenCalledTimes(2);
  });

  it('does not advance another manager when a task with the same name ends', async () => {
    const firstFinished = jest.fn();
    const secondFinished = jest.fn();
    const firstManager = new TaskManager(jest.fn(), firstFinished);
    const secondManager = new TaskManager(jest.fn(), secondFinished);
    const firstTask = { name: 'nuget-assistant' } as vscode.Task;
    const secondTask = { name: 'nuget-assistant' } as vscode.Task;

    firstManager.enqueue({ action: 'update', packageId: 'Package1' }, run(firstTask));
    secondManager.enqueue({ action: 'update', packageId: 'Package2' }, run(secondTask));
    await flushPromises();

    finishTask(firstTask);
    await flushPromises();

    expect(firstFinished).toHaveBeenCalledTimes(1);
    expect(secondFinished).not.toHaveBeenCalled();
    expect(tasks.executeTask).toHaveBeenCalledTimes(2);

    finishTask(secondTask);
    await flushPromises();
    expect(secondFinished).toHaveBeenCalledTimes(1);
  });

  it('disposes an idle listener immediately', () => {
    const manager = new TaskManager(jest.fn(), jest.fn());
    manager.dispose();
    expect(listeners[0].disposable.dispose).toHaveBeenCalledTimes(1);
  });

  it('continues queued tasks after disposal without calling panel callbacks', async () => {
    const progress = jest.fn();
    const finished = jest.fn();
    const manager = new TaskManager(progress, finished);
    const firstTask = { name: 'nuget-assistant' } as vscode.Task;
    const secondTask = { name: 'nuget-assistant' } as vscode.Task;

    manager.enqueue({ action: 'update', packageId: 'Package1' }, run(firstTask));
    manager.enqueue({ action: 'update', packageId: 'Package2' }, run(secondTask));
    await flushPromises();
    manager.dispose();

    expect(listeners[0].disposable.dispose).not.toHaveBeenCalled();
    finishTask(firstTask);
    await flushPromises();

    expect(tasks.executeTask).toHaveBeenLastCalledWith(secondTask);
    expect(progress).toHaveBeenCalledTimes(1);
    expect(finished).not.toHaveBeenCalled();
    expect(listeners[0].disposable.dispose).not.toHaveBeenCalled();

    finishTask(secondTask);
    await flushPromises();

    expect(finished).not.toHaveBeenCalled();
    expect(listeners[0].disposable.dispose).toHaveBeenCalledTimes(1);
  });

  it('terminates the active task, discards queued tasks, and reports completion', async () => {
    const finished = jest.fn();
    const firstTask = { name: 'nuget-assistant' } as vscode.Task;
    const secondTask = { name: 'nuget-assistant' } as vscode.Task;
    const manager = new TaskManager(jest.fn(), finished);

    manager.enqueue({ action: 'update', packageId: 'Package1' }, run(firstTask));
    manager.enqueue({ action: 'update', packageId: 'Package2' }, run(secondTask));
    await flushPromises();

    const activeExecution = executions.get(firstTask) as vscode.TaskExecution & { terminate: jest.Mock };
    activeExecution.terminate = jest.fn();
    manager.cancelTasks();

    expect(activeExecution.terminate).toHaveBeenCalledTimes(1);
    expect(tasks.executeTask).toHaveBeenCalledTimes(1);

    finishTask(firstTask);
    await flushPromises();

    expect(finished).toHaveBeenCalledTimes(1);
    expect(tasks.executeTask).toHaveBeenCalledTimes(1);
  });

  it('terminates a task if cancellation arrives before VS Code returns its execution', async () => {
    let resolveExecution: ((execution: vscode.TaskExecution) => void) | undefined;
    tasks.executeTask.mockImplementation(() => new Promise<vscode.TaskExecution>((resolve) => { resolveExecution = resolve; }));
    const task = { name: 'nuget-assistant' } as vscode.Task;
    const manager = new TaskManager(jest.fn(), jest.fn());
    manager.enqueue({ action: 'install', packageId: 'Package1' }, run(task));
    await Promise.resolve();
    manager.cancelTasks();

    const execution = { task, terminate: jest.fn() } as unknown as vscode.TaskExecution;
    resolveExecution?.(execution);
    await flushPromises();

    expect(execution.terminate).toHaveBeenCalledTimes(1);
  });

  it('continues the queue if VS Code rejects a task start', async () => {
    const failedTask = { name: 'nuget-assistant' } as vscode.Task;
    const nextTask = { name: 'nuget-assistant' } as vscode.Task;
    const startFailed = jest.fn();
    const finished = jest.fn();
    tasks.executeTask.mockImplementation((task: vscode.Task) => {
      if (task === failedTask) {
        return Promise.reject(new Error('task could not start'));
      }
      const execution = { task } as vscode.TaskExecution;
      executions.set(task, execution);
      return Promise.resolve(execution);
    });
    const manager = new TaskManager(jest.fn(), finished, startFailed);

    manager.enqueue({ action: 'update', packageId: 'Package1' }, run(failedTask));
    manager.enqueue({ action: 'update', packageId: 'Package2' }, run(nextTask));
    await flushPromises();

    expect(startFailed).toHaveBeenCalledWith(new Error('task could not start'), { action: 'update', packageId: 'Package1' });
    expect(tasks.executeTask).toHaveBeenLastCalledWith(nextTask);

    finishTask(nextTask);
    await flushPromises();
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it('resolves process exit codes and supports multi-step retry jobs before advancing', async () => {
    const firstTask = { name: 'nuget-assistant' } as vscode.Task;
    const retryTask = { name: 'nuget-assistant' } as vscode.Task;
    const nextTask = { name: 'nuget-assistant' } as vscode.Task;
    const recordedExitCodes: Array<number | undefined> = [];
    const manager = new TaskManager(jest.fn(), jest.fn());

    manager.enqueue({ action: 'update', packageId: 'Package1' }, async (runTask) => {
      const code1 = await runTask(firstTask);
      recordedExitCodes.push(code1);
      const code2 = await runTask(retryTask);
      recordedExitCodes.push(code2);
    });
    manager.enqueue({ action: 'update', packageId: 'Package2' }, run(nextTask));
    await flushPromises();

    const firstExec = executions.get(firstTask)!;
    processListeners.forEach(({ handler }) => handler({ execution: firstExec, exitCode: 1 }));
    finishTask(firstTask);
    await flushPromises();

    expect(tasks.executeTask).toHaveBeenLastCalledWith(retryTask);
    const retryExec = executions.get(retryTask)!;
    processListeners.forEach(({ handler }) => handler({ execution: retryExec, exitCode: 0 }));
    finishTask(retryTask);
    await flushPromises();

    expect(recordedExitCodes).toEqual([1, 0]);
    expect(tasks.executeTask).toHaveBeenLastCalledWith(nextTask);
  });

  it('starts the next queued job lazily only after async post-task work of the active job completes', async () => {
    let finishPostWork: (() => void) | undefined;
    const firstTask = { name: 'nuget-assistant' } as vscode.Task;
    const secondTask = { name: 'nuget-assistant' } as vscode.Task;
    const secondJob = jest.fn(run(secondTask));
    const manager = new TaskManager(jest.fn(), jest.fn());

    manager.enqueue({ action: 'install', packageId: 'Package1' }, async (runTask) => {
      await runTask(firstTask);
      await new Promise<void>((resolve) => { finishPostWork = resolve; });
    });
    manager.enqueue({ action: 'install', packageId: 'Package2' }, secondJob);
    await flushPromises();

    expect(secondJob).not.toHaveBeenCalled();
    finishTask(firstTask);
    await flushPromises();
    expect(secondJob).not.toHaveBeenCalled();

    finishPostWork?.();
    await flushPromises();
    expect(secondJob).toHaveBeenCalledTimes(1);
    expect(tasks.executeTask).toHaveBeenLastCalledWith(secondTask);
  });

  it('propagates task startup errors to the job so it can clean up before invoking the failure callback', async () => {
    const task = { name: 'nuget-assistant' } as vscode.Task;
    const cleanup = jest.fn();
    const failed = jest.fn();
    tasks.executeTask.mockRejectedValueOnce(new Error('task could not start'));
    const manager = new TaskManager(jest.fn(), jest.fn(), failed);

    manager.enqueue({ action: 'install', packageId: 'Package1' }, async (runTask) => {
      try {
        await runTask(task);
      } catch (error) {
        cleanup();
        throw error;
      }
    });
    await flushPromises();

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledWith(new Error('task could not start'), { action: 'install', packageId: 'Package1' });
  });

  function finishTask(task: vscode.Task): void {
    const execution = executions.get(task);
    if (!execution) {
      throw new Error('Task execution was not recorded.');
    }
    listeners.forEach(({ handler }) => handler({ execution }));
  }

  async function flushPromises(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
  }
});
