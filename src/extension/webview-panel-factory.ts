import * as path from 'node:path';
import * as vscode from 'vscode';
import { disposeAll } from './services/disposables';
import { getWebviewHtml } from './webview-html';

export interface ManagedWebviewPanel<THandler extends vscode.Disposable = vscode.Disposable> {
  readonly handler: THandler;
  reveal(column?: vscode.ViewColumn): void;
  reload(): void;
}

export interface ManagedWebviewPanelOptions<THandler extends vscode.Disposable = vscode.Disposable> {
  extensionPath: string;
  viewType: string;
  title: string | (() => string);
  route: Parameters<typeof getWebviewHtml>[2];
  column: vscode.ViewColumn;
  createHandler: (webview: vscode.Webview) => THandler;
  onDispose: () => void;
  onDidBecomeVisible?: (handler: THandler) => void;
}

export function createManagedWebviewPanel<THandler extends vscode.Disposable = vscode.Disposable>(
  options: ManagedWebviewPanelOptions<THandler>
): ManagedWebviewPanel<THandler> {
  const disposables: vscode.Disposable[] = [];
  const resolveTitle = (): string => (typeof options.title === 'function' ? options.title() : options.title);
  const panel = vscode.window.createWebviewPanel(options.viewType, resolveTitle(), options.column, {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.file(path.join(options.extensionPath, 'dist'))],
    retainContextWhenHidden: true,
  });
  panel.iconPath = vscode.Uri.file(path.join(options.extensionPath, 'images', 'logo.png'));

  const handler = options.createHandler(panel.webview);

  const reload = (): void => {
    panel.title = resolveTitle();
    panel.webview.html = getWebviewHtml(options.extensionPath, panel.webview, options.route);
  };

  if (options.onDidBecomeVisible) {
    panel.onDidChangeViewState?.((event) => {
      if (event.webviewPanel.visible) {
        options.onDidBecomeVisible?.(handler);
      }
    }, null, disposables);
  }

  let disposed = false;
  panel.onDidDispose(() => {
    if (disposed) {
      return;
    }
    disposed = true;
    options.onDispose();
    handler.dispose();
    panel.dispose();
    disposeAll(disposables);
  }, null, disposables);

  reload();

  return {
    handler,
    reveal: (column) => panel.reveal(column),
    reload,
  };
}
