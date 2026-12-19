import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { getWebviewHtml } from './webview-html';

describe('getWebviewHtml', () => {
  const cspSource = 'https://file+.vscode-resource.vscode-cdn.net';
  const descriptors: Array<[object, string, PropertyDescriptor | undefined]> = [];
  let extensionDir: string;

  const defineMock = (target: object, key: string, value: unknown) => {
    descriptors.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
  };

  const makeWebview = () =>
    ({
      cspSource,
      asWebviewUri: jest.fn(() => 'vscode-webview://app/dist'),
    }) as unknown as vscode.Webview;

  beforeEach(() => {
    descriptors.length = 0;
    extensionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuget-assistant-webview-html-'));
    const distDir = path.join(extensionDir, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html lang="en"><head><base href="/"></head><body><app-root></app-root></body></html>',
      'utf8'
    );
  });

  afterEach(() => {
    for (const [target, key, descriptor] of descriptors.reverse()) {
      if (descriptor) {
        Object.defineProperty(target, key, descriptor);
      } else {
        Reflect.deleteProperty(target, key);
      }
    }
    fs.rmSync(extensionDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('injects all restrictive CSP directives and replaces route, locale, and base href placeholders', () => {
    defineMock(vscode.workspace, 'getConfiguration', jest.fn(() => ({ get: () => 'en' })));
    defineMock(vscode, 'env', { language: 'en-US' });

    const html = getWebviewHtml(extensionDir, makeWebview(), 'configurations');
    const cspMatch = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);

    expect(cspMatch).not.toBeNull();
    const directives = new Map(
      (cspMatch?.[1] ?? '').split('; ').map((entry) => {
        const spaceIndex = entry.indexOf(' ');
        return [entry.slice(0, spaceIndex), entry.slice(spaceIndex + 1)];
      })
    );

    expect(directives.get('default-src')).toBe("'none'");
    expect(directives.get('connect-src')).toBe("'none'");
    expect(directives.get('script-src')).toBe(cspSource);
    expect(directives.get('script-src')).not.toContain("'unsafe-inline'");
    expect(directives.get('script-src')).not.toContain("'unsafe-eval'");
    expect(directives.get('object-src')).toBe("'none'");
    expect(directives.get('form-action')).toBe("'none'");
    expect(directives.get('base-uri')).toBe(cspSource);
    expect(directives.get('img-src')).toBe(`${cspSource} https: data:`);
    expect(directives.get('style-src')).toBe(`${cspSource} 'unsafe-inline'`);
    expect(directives.get('font-src')).toBe(`${cspSource} https: data:`);

    expect(html).toContain('<html lang="en-US">');
    expect(html).toContain('<meta name="nuget-assistant-route" content="configurations">');
    expect(html).toContain('<meta name="nuget-assistant-locale" content="en-US">');
    expect(html).toContain('<base href="vscode-webview://app/dist/">');
    expect(html).not.toContain('<base href="/">');
  });

  it.each([
    { setting: 'auto', ideLanguage: 'pt-PT', expectedLocale: 'pt-BR' },
    { setting: 'auto', ideLanguage: 'zh-TW', expectedLocale: 'zh-CN' },
    { setting: 'auto', ideLanguage: 'fr-FR', expectedLocale: 'en-US' },
    { setting: 'pt-BR', ideLanguage: 'en-US', expectedLocale: 'pt-BR' },
    { setting: 'en', ideLanguage: 'zh-CN', expectedLocale: 'en-US' },
  ])('resolves locale "$expectedLocale" for language setting "$setting" and IDE language "$ideLanguage"', ({ setting, ideLanguage, expectedLocale }) => {
    defineMock(vscode.workspace, 'getConfiguration', jest.fn(() => ({ get: () => setting })));
    defineMock(vscode, 'env', { language: ideLanguage });

    const html = getWebviewHtml(extensionDir, makeWebview(), 'packages');

    expect(html).toContain(`<html lang="${expectedLocale}">`);
    expect(html).toContain(`<meta name="nuget-assistant-locale" content="${expectedLocale}">`);
    expect(html).toContain('<meta name="nuget-assistant-route" content="packages">');
  });
});
