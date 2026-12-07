import * as path from 'node:path';
import * as vscode from 'vscode';
import ConfigPanel from './config-panel';
import WebviewMessageHandler from './services/webview-message-handler';
import { createManagedWebviewPanel, ManagedWebviewPanel } from './webview-panel-factory';

export default class UiPanel {
  public static readonly currentPanels: Record<string, UiPanel | undefined> = {};

  private static readonly viewType = 'angular';

  private readonly managed: ManagedWebviewPanel<WebviewMessageHandler>;

  public static createOrShow(
    extensionPath: string,
    projectFileUri: vscode.Uri,
    outputChannel: vscode.OutputChannel,
    workspaceState: vscode.Memento
  ) {
    const column = vscode.window.activeTextEditor?.viewColumn;
    const projectFilePath = projectFileUri.fsPath;
    const existingPanel = UiPanel.currentPanels[projectFilePath];

    if (existingPanel) {
      existingPanel.managed.reveal(column);
    } else {
      UiPanel.currentPanels[projectFilePath] = new UiPanel(
        extensionPath,
        column || vscode.ViewColumn.One,
        projectFileUri,
        outputChannel,
        workspaceState
      );
    }
    return UiPanel.currentPanels;
  }

  public static reloadAllForLanguageChange(): void {
    Object.values(UiPanel.currentPanels).forEach((panel) => panel?.managed.reload());
  }

  public static reloadAllSources(): void {
    Object.values(UiPanel.currentPanels).forEach((panel) => panel?.managed.handler.reloadSources());
  }

  private constructor(
    extensionPath: string,
    column: vscode.ViewColumn,
    projectFileUri: vscode.Uri,
    outputChannel: vscode.OutputChannel,
    workspaceState: vscode.Memento
  ) {
    this.managed = createManagedWebviewPanel({
      extensionPath,
      viewType: UiPanel.viewType,
      title: `NuGet Assistant: ${path.basename(projectFileUri.fsPath)}`,
      route: 'packages',
      column,
      createHandler: (webview) =>
        new WebviewMessageHandler(
          webview,
          projectFileUri.fsPath,
          outputChannel,
          workspaceState,
          () => ConfigPanel.createOrShow(extensionPath, outputChannel, () => UiPanel.reloadAllSources())
        ),
      onDidBecomeVisible: (handler) => handler.syncSourcesIfChanged(),
      onDispose: () => {
        UiPanel.currentPanels[projectFileUri.fsPath] = undefined;
      },
    });
  }
}
