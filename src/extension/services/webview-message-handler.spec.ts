import * as path from 'node:path';
import * as vscode from 'vscode';
import NuGetConfigLoader from './nuget-config-loader';
import ProjectFileLoader from './project-file-loader';
import SolutionLoader from './solution-loader';
import WebviewMessageHandler from './webview-message-handler';

describe('WebviewMessageHandler', () => {
  const sourceUrl = 'https://packages.example/v3/index.json';
  const descriptors = [
    [vscode.workspace, 'getConfiguration'],
    [vscode.workspace, 'onDidChangeConfiguration'],
    [vscode.tasks, 'onDidEndTask'],
  ] as const;

  const stubVscodeHost = (configOverrides: Record<string, unknown> = {}) => {
    const originals = descriptors.map(([target, key]) => [target, key, Object.getOwnPropertyDescriptor(target, key)] as const);
    let onConfigChanged: (() => void) | undefined;
    Object.defineProperty(vscode.workspace, 'getConfiguration', {
      configurable: true,
      value: jest.fn(() => ({
        get: (key: string, fallback: unknown) => (key in configOverrides ? configOverrides[key] : fallback),
      })),
    });
    Object.defineProperty(vscode.workspace, 'onDidChangeConfiguration', {
      configurable: true,
      value: jest.fn((callback: () => void) => {
        onConfigChanged = callback;
        return { dispose: jest.fn() };
      }),
    });
    Object.defineProperty(vscode.tasks, 'onDidEndTask', {
      configurable: true,
      value: jest.fn(() => ({ dispose: jest.fn() })),
    });
    return {
      triggerConfigChange: () => onConfigChanged?.(),
      restore: () => {
        for (const [target, key, descriptor] of originals) {
          if (descriptor) {
            Object.defineProperty(target, key, descriptor);
          } else {
            Reflect.deleteProperty(target, key);
          }
        }
      },
    };
  };

  it('loads the opened project and package feeds, then reloads feeds on configuration changes', async () => {
    const host = stubVscodeHost();
    let receiveMessage: ((message: unknown) => void) | undefined;
    const webview = {
      postMessage: jest.fn().mockResolvedValue(true),
      onDidReceiveMessage: jest.fn((callback: (message: unknown) => void) => { receiveMessage = callback; }),
    };
    const source = { name: 'Private', url: sourceUrl, authorizationHeader: 'Basic secret' };
    const project = { name: 'Demo.csproj', fsPath: path.resolve('workspace', 'Demo.csproj'), packages: [] };
    const loadProject = jest.spyOn(ProjectFileLoader.prototype, 'loadProjectAsync').mockResolvedValue(project);
    const loadSources = jest.spyOn(NuGetConfigLoader.prototype, 'loadAsync').mockResolvedValue([source]);

    try {
      const handler = new WebviewMessageHandler(
        webview as never,
        project.fsPath,
        { appendLine: jest.fn() } as never,
        { get: jest.fn(() => undefined), update: jest.fn() } as never
      );

      receiveMessage?.({ command: 'load-project' });
      await Promise.resolve();
      await Promise.resolve();

      expect(loadProject).toHaveBeenCalledWith(project.fsPath);
      expect(loadSources).toHaveBeenCalledTimes(1);
      expect(webview.postMessage).toHaveBeenCalledWith({ type: 'project', data: project });
      expect(webview.postMessage).toHaveBeenCalledWith({
        type: 'sources',
        data: [{ ...source, authorizationHeader: undefined }],
        selectedSourceUrl: undefined,
      });

      host.triggerConfigChange();
      await Promise.resolve();

      expect(loadSources).toHaveBeenCalledTimes(2);
      handler.dispose();
    } finally {
      loadProject.mockRestore();
      loadSources.mockRestore();
      host.restore();
    }
  });

  it('opens the configurations page and ignores malformed or unknown messages', () => {
    const host = stubVscodeHost();
    let receiveMessage: ((message: unknown) => void) | undefined;
    const webview = {
      postMessage: jest.fn(),
      onDidReceiveMessage: jest.fn((callback: (message: unknown) => void) => { receiveMessage = callback; }),
    };
    const openConfigurations = jest.fn();

    try {
      const handler = new WebviewMessageHandler(
        webview as never,
        '/repo/App.csproj',
        { appendLine: jest.fn() } as never,
        { get: jest.fn(() => undefined), update: jest.fn() } as never,
        openConfigurations
      );

      expect(() => receiveMessage?.(null)).not.toThrow();
      expect(() => receiveMessage?.({ command: 42 })).not.toThrow();
      expect(() => receiveMessage?.({ command: 'unrecognized' })).not.toThrow();

      receiveMessage?.({ command: 'open-nuget-config-page' });
      expect(openConfigurations).toHaveBeenCalledTimes(1);
      handler.dispose();
    } finally {
      host.restore();
    }
  });

  it.each(['.sln', '.slnx'])('loads a %s solution via SolutionLoader and posts a project-set message', async (extension) => {
    const host = stubVscodeHost();
    let receiveMessage: ((message: unknown) => void) | undefined;
    const webview = {
      postMessage: jest.fn().mockResolvedValue(true),
      onDidReceiveMessage: jest.fn((callback: (message: unknown) => void) => { receiveMessage = callback; }),
    };
    const solutionPath = path.resolve('workspace', `Demo${extension}`);
    const projectSet = {
      name: `Demo${extension}`,
      fsPath: solutionPath,
      projects: [{ name: 'App.csproj', fsPath: path.resolve('workspace', 'App.csproj'), packages: [] }],
    };
    const loadSolution = jest.spyOn(SolutionLoader.prototype, 'loadAsync').mockResolvedValue(projectSet);
    const loadSources = jest.spyOn(NuGetConfigLoader.prototype, 'loadAsync').mockResolvedValue([]);

    try {
      const handler = new WebviewMessageHandler(
        webview as never,
        solutionPath,
        { appendLine: jest.fn() } as never,
        { get: jest.fn(() => undefined), update: jest.fn() } as never
      );

      receiveMessage?.({ command: 'load-project' });
      await Promise.resolve();
      await Promise.resolve();

      expect(loadSolution).toHaveBeenCalledWith(solutionPath);
      expect(webview.postMessage).toHaveBeenCalledWith({ type: 'project-set', data: projectSet });
      handler.dispose();
    } finally {
      loadSolution.mockRestore();
      loadSources.mockRestore();
      host.restore();
    }
  });

  it('logs the error and shows an error toast when load-project fails', async () => {
    const host = stubVscodeHost({ loggingLevel: 'Information' });
    let receiveMessage: ((message: unknown) => void) | undefined;
    const webview = {
      postMessage: jest.fn().mockResolvedValue(true),
      onDidReceiveMessage: jest.fn((callback: (message: unknown) => void) => { receiveMessage = callback; }),
    };
    const outputChannel = { appendLine: jest.fn() };
    const loadProject = jest.spyOn(ProjectFileLoader.prototype, 'loadProjectAsync').mockRejectedValue(new Error('unreadable csproj'));
    const loadSources = jest.spyOn(NuGetConfigLoader.prototype, 'loadAsync').mockResolvedValue([]);
    const showError = jest.spyOn(vscode.window, 'showErrorMessage');
    showError.mockClear();

    try {
      const handler = new WebviewMessageHandler(
        webview as never,
        path.resolve('workspace', 'Broken.csproj'),
        outputChannel as never,
        { get: jest.fn(() => undefined), update: jest.fn() } as never
      );

      receiveMessage?.({ command: 'load-project' });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(outputChannel.appendLine).toHaveBeenCalledWith(expect.stringContaining('Error loading project: unreadable csproj'));
      expect(showError).toHaveBeenCalledWith(expect.stringContaining('unreadable csproj'));
      handler.dispose();
    } finally {
      loadProject.mockRestore();
      loadSources.mockRestore();
      showError.mockRestore();
      host.restore();
    }
  });

  it('reports package changes after project reload finishes and clears indicator on failure', async () => {
    const messageOrder: string[] = [];
    let finishProjectPost: (() => void) | undefined;
    const webview = {
      postMessage: jest.fn((message: { type: string }) => {
        messageOrder.push(message.type);
        if (message.type === 'project') {
          return new Promise<boolean>((resolve) => { finishProjectPost = () => resolve(true); });
        }
        return Promise.resolve(true);
      }),
    };
    const logger = { logHandledError: jest.fn() };
    const handler = Object.assign(Object.create(WebviewMessageHandler.prototype), {
      webview,
      logger,
      loadProject: jest.fn(async () => { await webview.postMessage({ type: 'project' }); }),
    }) as { reloadProjectAfterPackageOperations(): Promise<void>; loadProject: jest.Mock };

    const reload = handler.reloadProjectAfterPackageOperations();
    await Promise.resolve();
    expect(messageOrder).toEqual(['project']);
    finishProjectPost?.();
    await reload;
    expect(messageOrder).toEqual(['project', 'packages-changed', 'package-operation-complete']);

    webview.postMessage.mockClear();
    handler.loadProject.mockRejectedValueOnce(new Error('reload failed'));
    await handler.reloadProjectAfterPackageOperations();
    expect(logger.logHandledError).toHaveBeenCalledWith(expect.stringContaining('reload failed'), expect.any(Error));
    expect(webview.postMessage).toHaveBeenCalledWith({ type: 'package-operation-complete' });
    expect(webview.postMessage).not.toHaveBeenCalledWith({ type: 'packages-changed' });
  });

  it('filters unsafe sources, clears removed remembered sources, validates persisted sources, and reports load failures', async () => {
    const webview = { postMessage: jest.fn() };
    const workspaceState = { get: jest.fn(() => 'https://removed.example/v3/index.json'), update: jest.fn() };
    const logger = { log: jest.fn(), logHandledError: jest.fn() };
    const nuGetConfigLoader = {
      loadAsync: jest.fn().mockResolvedValue([
        { name: 'Private', url: sourceUrl, authorizationHeader: 'Basic secret' },
        { name: 'Unsupported', url: 'file:///packages' },
      ]),
    };
    const handler = Object.assign(Object.create(WebviewMessageHandler.prototype), {
      projectFilePath: path.resolve('workspace', 'demo.csproj'),
      configuredSources: [],
      nuGetConfigLoader,
      workspaceState,
      webview,
      logger,
    }) as {
      loadConfiguration(): void;
      saveSelectedSource(sourceUrl: unknown): Promise<void>;
    };

    handler.loadConfiguration();
    await Promise.resolve();

    expect(workspaceState.update).toHaveBeenCalledWith('nuget-assistant.selectedSourceUrl', '');
    expect(webview.postMessage).toHaveBeenCalledWith({
      type: 'sources',
      data: [{ name: 'Private', url: sourceUrl, authorizationHeader: undefined }],
      selectedSourceUrl: '',
    });

    workspaceState.update.mockClear();
    await handler.saveSelectedSource(sourceUrl);
    await handler.saveSelectedSource('');
    await handler.saveSelectedSource('https://unknown.example/index.json');
    await handler.saveSelectedSource(42);
    await handler.saveSelectedSource('x'.repeat(2049));
    expect(workspaceState.update).toHaveBeenCalledTimes(2);

    const showError = jest.spyOn(vscode.window, 'showErrorMessage');
    nuGetConfigLoader.loadAsync.mockRejectedValueOnce(new Error('invalid config'));
    handler.loadConfiguration();
    await Promise.resolve();
    expect(logger.logHandledError).toHaveBeenCalledWith(expect.stringContaining('invalid config'), expect.any(Error));
    expect(showError).toHaveBeenCalledWith(expect.stringContaining('invalid config'));
  });

  it('validates project targets for single projects, solutions, unsupported files, and unreadable solutions', () => {
    const make = (projectFilePath: string, allowed: string[]) =>
      Object.assign(Object.create(WebviewMessageHandler.prototype), {
        projectFilePath,
        solutionLoader: { readProjectPaths: jest.fn(() => allowed) },
      }) as { getValidatedProjectPaths(message: { projectPaths: unknown }): string[]; solutionLoader: { readProjectPaths: jest.Mock } };

    const projectFilePath = path.resolve('workspace', 'demo.csproj');
    const single = make(projectFilePath, []);
    expect(single.getValidatedProjectPaths({ projectPaths: [projectFilePath] })).toEqual([projectFilePath]);
    expect(single.getValidatedProjectPaths({ projectPaths: [path.resolve('workspace', 'other.csproj')] })).toEqual([]);

    const solutionPath = path.resolve('workspace', 'demo.sln');
    const appPath = path.resolve('workspace', 'app', 'app.csproj');
    const solution = make(solutionPath, [appPath]);
    expect(solution.getValidatedProjectPaths({ projectPaths: [appPath] })).toEqual([appPath]);
    expect(solution.solutionLoader.readProjectPaths).toHaveBeenCalledWith(solutionPath);

    expect(make(path.resolve('workspace', 'readme.txt'), []).getValidatedProjectPaths({ projectPaths: [appPath] })).toEqual([]);

    const unreadable = make(solutionPath, []);
    unreadable.solutionLoader.readProjectPaths.mockImplementation(() => { throw new Error('broken solution'); });
    expect(unreadable.getValidatedProjectPaths({ projectPaths: [appPath] })).toEqual([]);
  });

  it('reloads sources on demand, skips unchanged visibility syncs, and ignores stale loads', async () => {
    const webview = { postMessage: jest.fn() };
    const workspaceState = { get: jest.fn(() => undefined), update: jest.fn() };
    const logger = { log: jest.fn(), logHandledError: jest.fn() };
    const initialSource = { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', authorizationHeader: undefined };
    const addedSource = { name: 'NewFeed', url: sourceUrl, authorizationHeader: undefined };
    const nuGetConfigLoader = {
      loadAsync: jest.fn(),
    };
    const handler = Object.assign(Object.create(WebviewMessageHandler.prototype), {
      projectFilePath: path.resolve('workspace', 'demo.csproj'),
      configuredSources: [],
      nuGetConfigLoader,
      workspaceState,
      webview,
      logger,
    }) as {
      reloadSources(): void;
      syncSourcesIfChanged(): void;
    };

    nuGetConfigLoader.loadAsync.mockResolvedValueOnce([initialSource]);
    handler.reloadSources();
    await Promise.resolve();
    expect(webview.postMessage).toHaveBeenCalledTimes(1);

    webview.postMessage.mockClear();
    nuGetConfigLoader.loadAsync.mockResolvedValueOnce([initialSource]);
    handler.syncSourcesIfChanged();
    await Promise.resolve();
    expect(webview.postMessage).not.toHaveBeenCalled();

    nuGetConfigLoader.loadAsync.mockResolvedValueOnce([initialSource, addedSource]);
    handler.syncSourcesIfChanged();
    await Promise.resolve();
    expect(webview.postMessage).toHaveBeenCalledWith({
      type: 'sources',
      data: [initialSource, addedSource],
      selectedSourceUrl: undefined,
    });

    webview.postMessage.mockClear();
    const showError = jest.spyOn(vscode.window, 'showErrorMessage');
    showError.mockClear();
    nuGetConfigLoader.loadAsync.mockRejectedValueOnce(new Error('temporary parse error'));
    handler.syncSourcesIfChanged();
    await Promise.resolve();
    expect(showError).not.toHaveBeenCalled();
    expect(webview.postMessage).not.toHaveBeenCalled();

    let resolveStale!: (value: Array<typeof initialSource>) => void;
    const stalePromise = new Promise<Array<typeof initialSource>>((resolve) => { resolveStale = resolve; });
    nuGetConfigLoader.loadAsync.mockReturnValueOnce(stalePromise);
    nuGetConfigLoader.loadAsync.mockResolvedValueOnce([initialSource]);
    handler.reloadSources();
    handler.reloadSources();
    await Promise.resolve();
    resolveStale([initialSource, addedSource]);
    await Promise.resolve();
    expect(webview.postMessage).toHaveBeenCalledTimes(1);
    expect(webview.postMessage).toHaveBeenCalledWith({
      type: 'sources',
      data: [initialSource],
      selectedSourceUrl: undefined,
    });
  });
});
