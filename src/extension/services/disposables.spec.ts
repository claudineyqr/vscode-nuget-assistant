import * as vscode from 'vscode';
import { disposeAll } from './disposables';

describe('disposeAll', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('disposes every item and drains the array so a second call is a no-op', () => {
    const first = { dispose: jest.fn() };
    const second = { dispose: jest.fn() };
    const disposables: vscode.Disposable[] = [first, second];

    disposeAll(disposables);

    expect(disposables).toEqual([]);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(second.dispose).toHaveBeenCalledTimes(1);

    disposeAll(disposables);

    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(vscode.Disposable.from).toHaveBeenCalledTimes(1);
  });

  it('handles an empty array without invoking vscode.Disposable.from', () => {
    const disposables: vscode.Disposable[] = [];

    expect(() => disposeAll(disposables)).not.toThrow();
    expect(vscode.Disposable.from).not.toHaveBeenCalled();
  });

  it('falls back to disposing each item manually when vscode.Disposable.from is unavailable', () => {
    const descriptor = Object.getOwnPropertyDescriptor(vscode.Disposable, 'from');
    Object.defineProperty(vscode.Disposable, 'from', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    const first = { dispose: jest.fn() };
    const second = { dispose: jest.fn() };
    const disposables: vscode.Disposable[] = [first, second];

    try {
      disposeAll(disposables);

      expect(disposables).toEqual([]);
      expect(first.dispose).toHaveBeenCalledTimes(1);
      expect(second.dispose).toHaveBeenCalledTimes(1);
    } finally {
      if (descriptor) {
        Object.defineProperty(vscode.Disposable, 'from', descriptor);
      } else {
        Reflect.deleteProperty(vscode.Disposable, 'from');
      }
    }
  });
});
