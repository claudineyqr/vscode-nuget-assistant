import * as vscode from 'vscode';
import { PackageOperationStatus } from '../../shared/models/extension-message';

interface QueuedTask {
  task?: vscode.Task;
  prepare?: () => Promise<TaskPreparation>;
  operation: PackageOperationStatus;
  onProcessEnd?: (exitCode: number | undefined) => TaskPreparation | void | Promise<TaskPreparation | void>;
  processExitCode?: number;
}

export interface TaskPreparation {
  task: vscode.Task;
  onProcessEnd?: (exitCode: number | undefined) => TaskPreparation | void | Promise<TaskPreparation | void>;
}

export class TaskManager {
  private readonly currentTasks: QueuedTask[] = [];
  private readonly taskEndListener: vscode.Disposable;
  private readonly taskProcessEndListener: vscode.Disposable;
  private currentExecution: vscode.TaskExecution | undefined;
  private isDisposed = false;
  private cancellationRequested = false;
  private isFinishingTasks = false;

  constructor(
    private readonly operationChangedCallback: (operation: PackageOperationStatus) => void,
    private readonly tasksFinishedCallback: () => void | Promise<void>,
    private readonly taskStartFailedCallback: (error: unknown, operation: PackageOperationStatus) => void = () => undefined
  ) {
    this.taskEndListener = vscode.tasks.onDidEndTask((taskEvent) => void this.handleTaskEnded(taskEvent));
    this.taskProcessEndListener = vscode.tasks.onDidEndTaskProcess?.((event) => {
      const activeTask = this.currentTasks[0];
      if (activeTask && (event.execution === this.currentExecution || event.execution.task === activeTask.task)) {
        activeTask.processExitCode = event.exitCode;
      }
    }) ?? { dispose: () => undefined };
  }

  public executeTask(
    taskOrFactory: vscode.Task | (() => Promise<TaskPreparation>),
    operation: PackageOperationStatus
  ): void {
    if (this.isDisposed) {
      return;
    }

    const shouldStart = this.currentTasks.length === 0 && !this.isFinishingTasks;
    const queuedTask: QueuedTask = typeof taskOrFactory === 'function'
      ? { prepare: taskOrFactory, operation }
      : { task: taskOrFactory, operation };
    this.currentTasks.push(queuedTask);
    if (shouldStart) {
      void this.executeCurrentTask(queuedTask);
    }
  }

  public dispose(): void {
    this.isDisposed = true;
    if (this.currentTasks.length === 0) {
      this.disposeListeners();
    }
  }

  public cancelTasks(): void {
    if (this.currentTasks.length === 0) {
      return;
    }

    if (this.isFinishingTasks) {
      this.currentTasks.splice(0);
      this.cancellationRequested = false;
      return;
    }

    this.cancellationRequested = true;
    this.currentTasks.splice(1);
    this.currentExecution?.terminate();
  }

  private async handleTaskEnded(taskEvent: vscode.TaskEndEvent): Promise<void> {
    const activeTask = this.currentTasks[0];
    if (!activeTask) {
      return;
    }
    const isCurrentExecution = taskEvent.execution === this.currentExecution ||
      (this.currentExecution === undefined && taskEvent.execution.task === activeTask.task);
    if (!isCurrentExecution) {
      return;
    }

    this.currentExecution = undefined;
    const retry = await this.invokeProcessEnd(activeTask, activeTask.processExitCode);
    if (this.currentTasks[0] !== activeTask) {
      return;
    }
    if (retry) {
      activeTask.task = retry.task;
      activeTask.onProcessEnd = retry.onProcessEnd;
      activeTask.processExitCode = undefined;
      void this.executeCurrentTask(activeTask);
      return;
    }
    this.advanceQueue();
  }

  private async executeCurrentTask(queuedTask: QueuedTask): Promise<void> {
    if (!this.isDisposed) {
      this.operationChangedCallback(queuedTask.operation);
    }

    try {
      if (queuedTask.prepare) {
        const prepared = await queuedTask.prepare();
        queuedTask.task = prepared.task;
        queuedTask.onProcessEnd = prepared.onProcessEnd;
        queuedTask.prepare = undefined;
      }
      const execution = await vscode.tasks.executeTask(queuedTask.task!);
      if (this.currentTasks[0] === queuedTask) {
        this.currentExecution = execution;
        if (this.cancellationRequested) {
          execution.terminate();
        }
      }
    } catch (error) {
      if (this.currentTasks[0] !== queuedTask) {
        return;
      }
      await this.invokeProcessEnd(queuedTask, undefined);
      if (this.currentTasks[0] !== queuedTask) {
        return;
      }
      this.taskStartFailedCallback(error, queuedTask.operation);
      this.currentExecution = undefined;
      this.advanceQueue();
    }
  }

  private advanceQueue(): void {
    this.currentTasks.shift();
    if (this.currentTasks.length > 0) {
      void this.executeCurrentTask(this.currentTasks[0]);
    } else {
      void this.finishTasks();
    }
  }

  private async finishTasks(): Promise<void> {
    if (this.isDisposed) {
      this.cancellationRequested = false;
      this.disposeListeners();
      return;
    }

    this.isFinishingTasks = true;
    this.cancellationRequested = false;
    try {
      await this.tasksFinishedCallback();
    } catch {
      // Errors are handled by the caller's callback.
    } finally {
      this.isFinishingTasks = false;
    }

    if (this.currentTasks.length > 0) {
      void this.executeCurrentTask(this.currentTasks[0]);
    } else if (this.isDisposed) {
      this.disposeListeners();
    }
  }

  private async invokeProcessEnd(queuedTask: QueuedTask, exitCode: number | undefined): Promise<TaskPreparation | void> {
    try {
      return await queuedTask.onProcessEnd?.(exitCode);
    } catch {
      return undefined;
    }
  }

  private disposeListeners(): void {
    this.taskEndListener.dispose();
    this.taskProcessEndListener.dispose();
  }
}
