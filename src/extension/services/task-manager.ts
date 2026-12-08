import * as vscode from 'vscode';
import { PackageOperationStatus } from '../../shared/models/extension-message';

export type TaskRunner = (task: vscode.Task) => Promise<number | undefined>;
export type QueuedOperation = (runTask: TaskRunner) => Promise<void>;

interface QueueEntry {
  operation: PackageOperationStatus;
  job: QueuedOperation;
}

interface PendingTask {
  task: vscode.Task;
  execution?: vscode.TaskExecution;
  exitCode?: number;
  resolve: (exitCode: number | undefined) => void;
}

export class TaskManager {
  private readonly queue: QueueEntry[] = [];
  private readonly taskEndListener: vscode.Disposable;
  private readonly taskProcessEndListener: vscode.Disposable;
  private pendingTask: PendingTask | undefined;
  private isDraining = false;
  private isRunningJob = false;
  private isDisposed = false;
  private cancellationRequested = false;

  constructor(
    private readonly operationChangedCallback: (operation: PackageOperationStatus) => void,
    private readonly tasksFinishedCallback: () => void | Promise<void>,
    private readonly operationFailedCallback: (error: unknown, operation: PackageOperationStatus) => void = () => undefined
  ) {
    this.taskEndListener = vscode.tasks.onDidEndTask((event) => this.handleTaskEnded(event));
    this.taskProcessEndListener = vscode.tasks.onDidEndTaskProcess?.((event) => {
      if (this.pendingTask && this.matchesPendingTask(event.execution)) {
        this.pendingTask.exitCode = event.exitCode;
      }
    }) ?? { dispose: () => undefined };
  }

  public enqueue(operation: PackageOperationStatus, job: QueuedOperation): void {
    if (this.isDisposed) {
      return;
    }
    this.queue.push({ operation, job });
    if (!this.isDraining) {
      void this.drainQueue();
    }
  }

  public cancelTasks(): void {
    if (!this.isRunningJob) {
      this.queue.splice(0);
      this.cancellationRequested = false;
      return;
    }
    this.cancellationRequested = true;
    this.queue.splice(1);
    this.pendingTask?.execution?.terminate();
  }

  public dispose(): void {
    this.isDisposed = true;
    if (!this.isDraining) {
      this.disposeListeners();
    }
  }

  private async drainQueue(): Promise<void> {
    this.isDraining = true;
    try {
      await this.processNextEntry();
    } finally {
      this.isDraining = false;
      if (this.isDisposed) {
        this.disposeListeners();
      }
    }
  }

  private async processNextEntry(): Promise<void> {
    const entry = this.queue[0];
    if (!entry) {
      return;
    }

    this.isRunningJob = true;
    if (!this.isDisposed) {
      this.operationChangedCallback(entry.operation);
    }
    try {
      await entry.job((task) => this.runSingleTask(task));
    } catch (error) {
      this.operationFailedCallback(error, entry.operation);
    } finally {
      this.isRunningJob = false;
      this.queue.shift();
    }

    if (this.queue.length > 0) {
      return this.processNextEntry();
    }

    this.cancellationRequested = false;
    if (!this.isDisposed) {
      try {
        await this.tasksFinishedCallback();
      } catch {
        // Errors are handled by the caller's completion callback.
      }
    }

    if (this.queue.length > 0) {
      return this.processNextEntry();
    }
  }

  private async runSingleTask(task: vscode.Task): Promise<number | undefined> {
    let resolveEnd!: (exitCode: number | undefined) => void;
    const ended = new Promise<number | undefined>((resolve) => {
      resolveEnd = resolve;
    });
    const pending: PendingTask = { task, resolve: resolveEnd };
    this.pendingTask = pending;

    try {
      const execution = await vscode.tasks.executeTask(task);
      pending.execution = execution;
      if (this.cancellationRequested) {
        execution.terminate();
      }
    } catch (error) {
      if (this.pendingTask === pending) {
        this.pendingTask = undefined;
      }
      throw error;
    }

    return ended;
  }

  private handleTaskEnded(event: vscode.TaskEndEvent): void {
    if (!this.pendingTask || !this.matchesPendingTask(event.execution)) {
      return;
    }
    const completed = this.pendingTask;
    this.pendingTask = undefined;
    completed.resolve(completed.exitCode);
  }

  private matchesPendingTask(execution: vscode.TaskExecution): boolean {
    if (!this.pendingTask) {
      return false;
    }
    return execution === this.pendingTask.execution ||
      (this.pendingTask.execution === undefined && execution.task === this.pendingTask.task);
  }

  private disposeListeners(): void {
    this.taskEndListener.dispose();
    this.taskProcessEndListener.dispose();
  }
}
