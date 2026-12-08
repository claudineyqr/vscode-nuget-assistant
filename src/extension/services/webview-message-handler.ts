import * as path from 'node:path';
import * as vscode from 'vscode';
import { ExtensionMessage } from '../../shared/models/extension-message';
import { PackageSource } from '../../shared/models/package-source';
import { InstallMessage, InstallPackagesMessage, NuGetHttpRequestMessage, UninstallMessage } from '../../shared/models/ui-message';
import { formatErrorMessage } from '../../shared/utils/error-message';
import { ExtensionLogger } from './extension-logger';
import { disposeAll } from './disposables';
import { localize } from './localization';
import NuGetConfigLoader from './nuget-config-loader';
import { NuGetHttpClient } from './nuget-http-client';
import { PackageOperationRunner } from './package-operation-runner';
import { ProjectFileEditor } from './project-file-editor';
import ProjectFileLoader from './project-file-loader';
import { isRecord, parseHttpUrl, redactPackageSourceCredentials, validateProjectTargets } from './security-validation';
import SolutionLoader from './solution-loader';
import { TaskManager } from './task-manager';

export default class WebviewMessageHandler {
  private static readonly selectedSourceKey = 'nuget-assistant.selectedSourceUrl';

  private readonly disposables: vscode.Disposable[] = [];
  private readonly logger: ExtensionLogger;
  private readonly projectFileLoader: ProjectFileLoader;
  private readonly solutionLoader: SolutionLoader;
  private readonly nuGetConfigLoader: NuGetConfigLoader;
  private readonly taskManager: TaskManager;
  private readonly httpClient: NuGetHttpClient;
  private readonly packageOperations: PackageOperationRunner;
  private configuredSources: PackageSource[] = [];
  private configurationLoadVersion = 0;

  public constructor(
    private readonly webview: vscode.Webview,
    private readonly projectFilePath: string,
    outputChannel: vscode.OutputChannel,
    private readonly workspaceState: vscode.Memento,
    private readonly openNuGetConfigPage: () => void = () => undefined
  ) {
    this.logger = new ExtensionLogger(outputChannel);
    this.projectFileLoader = new ProjectFileLoader();
    this.solutionLoader = new SolutionLoader(this.projectFileLoader);
    this.nuGetConfigLoader = new NuGetConfigLoader(process.env, undefined, (message) => this.logger.log(message));
    this.httpClient = new NuGetHttpClient(this.logger);
    this.taskManager = new TaskManager(
      (operation) => this.webview.postMessage({ type: 'package-operation-progress', operation }),
      () => this.reloadProjectAfterPackageOperations(),
      (error, operation) => {
        const details = formatErrorMessage(error);
        this.logger.logHandledError(`Error starting package operation for ${operation.packageId}: ${details}`, error);
        vscode.window.showErrorMessage(localize('error.startPackageOperation', operation.packageId, details));
      }
    );
    this.packageOperations = new PackageOperationRunner(
      this.taskManager,
      new ProjectFileEditor(),
      this.logger,
      (message) => this.getValidatedProjectPaths(message)
    );

    this.webview.onDidReceiveMessage((message: unknown) => this.handleMessage(message), null, this.disposables);
    vscode.workspace.onDidChangeConfiguration(() => this.loadConfiguration(), null, this.disposables);
  }

  public dispose(): void {
    this.taskManager.dispose();
    this.httpClient.cancelAll();
    disposeAll(this.disposables);
  }

  public reloadSources(): void {
    this.loadConfiguration();
  }

  public syncSourcesIfChanged(): void {
    this.loadConfiguration({ onlyIfChanged: true, silentErrors: true });
  }

  private handleMessage(message: unknown): void {
    if (!isRecord(message) || typeof message['command'] !== 'string') {
      return;
    }
    switch (message['command']) {
      case 'add-package':
        this.packageOperations.addPackage(message as unknown as InstallMessage, this.configuredSources);
        return;
      case 'add-packages':
        this.packageOperations.addPackages(message as unknown as InstallPackagesMessage, this.configuredSources);
        return;
      case 'remove-package':
        this.packageOperations.removePackage(message as unknown as UninstallMessage);
        return;
      case 'cancel-package-operation':
        this.taskManager.cancelTasks();
        return;
      case 'load-project':
        void this.loadProject().catch((error) => {
          const details = formatErrorMessage(error);
          this.logger.logHandledError(`Error loading project: ${details}`, error);
          vscode.window.showErrorMessage(localize('error.loadProject', details));
        });
        this.loadConfiguration();
        return;
      case 'reload-sources':
        this.loadConfiguration();
        return;
      case 'open-nuget-config-page':
        this.openNuGetConfigPage();
        return;
      case 'select-source':
        this.httpClient.cancelAll();
        void this.saveSelectedSource(message['sourceUrl']);
        return;
      case 'nuget-diagnostic':
        if (typeof message['message'] === 'string') {
          const diagnostic = formatErrorMessage(message['message']);
          if (message['severity'] === 'error') {
            this.logger.logError(diagnostic);
          } else {
            this.logger.log(diagnostic);
          }
        }
        return;
      case 'nuget-http-request':
        void this.httpClient.handleRequest(
          message as unknown as NuGetHttpRequestMessage,
          this.configuredSources,
          (payload) => this.webview.postMessage(payload)
        );
        return;
    }
  }

  private getValidatedProjectPaths(message: UninstallMessage): string[] {
    const selectedPaths = message.projectPaths ?? (typeof message.projectName === 'string' ? [message.projectName] : []);
    const extension = path.extname(this.projectFilePath).toLowerCase();
    let allowedPaths: string[];
    try {
      if (extension === '.sln' || extension === '.slnx') {
        allowedPaths = this.solutionLoader.readProjectPaths(this.projectFilePath);
      } else if (['.csproj', '.vbproj', '.fsproj'].includes(extension)) {
        allowedPaths = [this.projectFilePath];
      } else {
        allowedPaths = [];
      }
    } catch {
      return [];
    }
    return validateProjectTargets(selectedPaths, allowedPaths);
  }

  private async loadProject(): Promise<void> {
    const extension = path.extname(this.projectFilePath).toLowerCase();
    const isSolution = extension === '.sln' || extension === '.slnx';
    const message: ExtensionMessage = isSolution
      ? { type: 'project-set', data: await this.solutionLoader.loadAsync(this.projectFilePath) }
      : { type: 'project', data: await this.projectFileLoader.loadProjectAsync(this.projectFilePath) };
    await this.webview.postMessage(message);
  }

  private async reloadProjectAfterPackageOperations(): Promise<void> {
    try {
      await this.loadProject();
      await this.webview.postMessage({ type: 'packages-changed' });
    } catch (error) {
      const details = formatErrorMessage(error);
      this.logger.logHandledError(`Error reloading project after package operations: ${details}`, error);
      vscode.window.showErrorMessage(localize('error.reloadProject', details));
    } finally {
      await this.webview.postMessage({ type: 'package-operation-complete' });
    }
  }

  private loadConfiguration(options: { onlyIfChanged?: boolean; silentErrors?: boolean } = {}): void {
    const loadVersion = (this.configurationLoadVersion ?? 0) + 1;
    this.configurationLoadVersion = loadVersion;
    const previousSources = this.configuredSources;
    if (!options.onlyIfChanged) {
      this.configuredSources = [];
    }
    this.logger.log(`Loading sources for ${this.projectFilePath}`);
    this.nuGetConfigLoader
      .loadAsync(this.projectFilePath)
      .then((sources) => {
        if (loadVersion !== this.configurationLoadVersion) {
          return;
        }
        const safeSources = sources.filter((source) => parseHttpUrl(source.url));
        if (safeSources.length !== sources.length) {
          this.logger.log(`Skipped ${sources.length - safeSources.length} NuGet source(s) with unsupported protocols or credentials in the URL.`);
        }
        if (options.onlyIfChanged && arePackageSourcesEqual(previousSources, safeSources)) {
          return;
        }
        this.configuredSources = safeSources;
        const selectedSourceUrl = this.resolvePreferredSourceUrl(safeSources);
        const message: ExtensionMessage = {
          type: 'sources',
          data: redactPackageSourceCredentials(safeSources),
          selectedSourceUrl,
        };
        this.webview.postMessage(message);
      })
      .catch((error) => {
        if (loadVersion !== this.configurationLoadVersion) {
          return;
        }
        const details = formatErrorMessage(error);
        this.logger.logHandledError(`Error loading NuGet.Config: ${details}`, error);
        if (!options.silentErrors) {
          vscode.window.showErrorMessage(localize('error.loadNugetConfig', details));
        }
      });
  }

  private resolvePreferredSourceUrl(safeSources: PackageSource[]): string | undefined {
    const preferred = this.workspaceState.get<unknown>(WebviewMessageHandler.selectedSourceKey);
    if (typeof preferred === 'string') {
      const resolved = preferred === '' || safeSources.some((source) => source.url === preferred) ? preferred : '';
      if (resolved !== preferred) {
        void this.workspaceState.update(WebviewMessageHandler.selectedSourceKey, resolved);
      }
      return resolved;
    }
    if (preferred !== undefined) {
      void this.workspaceState.update(WebviewMessageHandler.selectedSourceKey, undefined);
    }
    return undefined;
  }

  private async saveSelectedSource(sourceUrl: unknown): Promise<void> {
    if (typeof sourceUrl !== 'string' || sourceUrl.length > 2048) {
      return;
    }
    if (sourceUrl !== '' && !this.configuredSources.some((source) => source.url === sourceUrl)) {
      return;
    }
    await this.workspaceState.update(WebviewMessageHandler.selectedSourceKey, sourceUrl);
  }
}

function arePackageSourcesEqual(left: PackageSource[], right: PackageSource[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((source, index) => {
    const other = right[index];
    return (
      source.name === other.name &&
      source.url === other.url &&
      source.authorizationHeader === other.authorizationHeader
    );
  });
}
