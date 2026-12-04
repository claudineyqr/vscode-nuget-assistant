import * as vscode from 'vscode';

export function disposeAll(disposables: vscode.Disposable[]): void {
  const toDispose = disposables.splice(0, disposables.length);
  if (toDispose.length === 0) {
    return;
  }
  if (typeof vscode.Disposable?.from === 'function') {
    vscode.Disposable.from(...toDispose).dispose();
    return;
  }
  for (const disposable of toDispose) {
    disposable.dispose();
  }
}
