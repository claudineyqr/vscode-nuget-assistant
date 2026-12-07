import * as vscode from 'vscode';
import { localize } from './services/localization';
import NuGetConfigMessageHandler from './services/nuget-config-message-handler';
import { createManagedWebviewPanel, ManagedWebviewPanel } from './webview-panel-factory';

export default class ConfigPanel {
  public static currentPanel: ConfigPanel | undefined = undefined;

  private static readonly viewType = 'nuget-assistant-configurations';

  private readonly managed: ManagedWebviewPanel;

  public static createOrShow(
    extensionPath: string,
    outputChannel: vscode.OutputChannel,
    onConfigSaved?: () => void
  ): ConfigPanel | undefined {
    const column = vscode.window.activeTextEditor?.viewColumn;
    if (ConfigPanel.currentPanel) {
      ConfigPanel.currentPanel.managed.reveal(column);
      return ConfigPanel.currentPanel;
    }

    ConfigPanel.currentPanel = new ConfigPanel(
      extensionPath,
      column ?? vscode.ViewColumn.One,
      outputChannel,
      onConfigSaved
    );
    return ConfigPanel.currentPanel;
  }

  public static reloadAllForLanguageChange(): void {
    ConfigPanel.currentPanel?.managed.reload();
  }

  private constructor(
    extensionPath: string,
    column: vscode.ViewColumn,
    outputChannel: vscode.OutputChannel,
    onConfigSaved?: () => void
  ) {
    this.managed = createManagedWebviewPanel({
      extensionPath,
      viewType: ConfigPanel.viewType,
      title: () => localize('command.manageConfigurations'),
      route: 'configurations',
      column,
      createHandler: (webview) => new NuGetConfigMessageHandler(webview, outputChannel, onConfigSaved),
      onDispose: () => {
        ConfigPanel.currentPanel = undefined;
      },
    });
  }
}
