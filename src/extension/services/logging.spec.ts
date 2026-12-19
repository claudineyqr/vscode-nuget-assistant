jest.mock('vscode', () => ({
  workspace: { getConfiguration: jest.fn() },
}), { virtual: true });

import * as vscode from 'vscode';
import { NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';
import { ExtensionLogger, LoggingLevel } from './extension-logger';
import WebviewMessageHandler from './webview-message-handler';

describe('ExtensionLogger logging levels', () => {
  let level: string | undefined;
  let bodyLimitKb: unknown;
  let appendLine: jest.Mock;
  let logger: ExtensionLogger;

  beforeEach(() => {
    level = undefined;
    bodyLimitKb = undefined;
    appendLine = jest.fn();
    (vscode.workspace.getConfiguration as jest.Mock).mockReturnValue({
      get: jest.fn((key: string, defaultValue: unknown) => {
        if (key === 'loggingLevel') {
          return level === undefined ? defaultValue : level;
        }
        if (key === 'debugResponseBodyLimitKb') {
          return bodyLimitKb === undefined ? defaultValue : bodyLimitKb;
        }
        return defaultValue;
      }),
    });
    logger = new ExtensionLogger({ appendLine } as unknown as vscode.OutputChannel);
  });

  it('defaults to None and suppresses all log messages', () => {
    logger.log('existing event');
    logger.logError('network failure');
    logger.logHttpResponse(404, 'https://feed.test/index.json');

    expect(appendLine).not.toHaveBeenCalled();
  });

  it('logs only failed HTTP calls at Error level', () => {
    level = 'Error';
    logger.log('existing event');
    logger.logError('network failure');
    logger.logHttpResponse(200, 'https://feed.test/index.json');
    logger.logHttpResponse(503, 'https://feed.test/index.json');

    expect(appendLine).toHaveBeenCalledTimes(2);
    expect(appendLine.mock.calls[0][0]).toContain('network failure');
    expect(appendLine.mock.calls[1][0]).toContain('NuGet HTTP 503');
  });

  it('records parsing diagnostics as errors and filters informational diagnostics at Error level', () => {
    level = 'Error';
    const handler = Object.assign(Object.create(WebviewMessageHandler.prototype), { logger }) as {
      handleMessage(message: unknown): void;
    };
    handler.handleMessage({ command: 'nuget-diagnostic', message: 'Invalid JSON', severity: 'error' });
    handler.handleMessage({ command: 'nuget-diagnostic', message: 'Request started', severity: 'information' });

    expect(appendLine).toHaveBeenCalledTimes(1);
    expect(appendLine.mock.calls[0][0]).toContain('Invalid JSON');
  });

  it('applies level changes immediately and emits debug details only in Debug', () => {
    logger.logHttpDebug('HTTP response body');
    level = 'Debug';
    logger.logHttpDebug('HTTP response body');

    expect(appendLine).toHaveBeenCalledTimes(1);
    expect(appendLine.mock.calls[0][0]).toContain('DEBUG HTTP response body');
  });

  it('uses the configured body limit, trims multibyte UTF-8 boundaries, and preserves the 32 KB default', () => {
    const truncated = logger.truncateResponseBody('x'.repeat(10 * 1024));
    const complete = logger.truncateResponseBody('short response');

    expect(Buffer.byteLength(truncated.text, 'utf8')).toBe(10 * 1024);
    expect(truncated).toMatchObject({ truncated: false, byteLength: 10 * 1024, limitKb: 32 });
    expect(complete).toMatchObject({ text: 'short response', truncated: false, limitKb: 32 });

    bodyLimitKb = 2;
    const customLimit = logger.truncateResponseBody('x'.repeat(10 * 1024));
    expect(Buffer.byteLength(customLimit.text, 'utf8')).toBe(2 * 1024);
    expect(customLimit.limitKb).toBe(2);

    bodyLimitKb = 1;
    const unicodeLimit = logger.truncateResponseBody(`${'x'.repeat(1023)}😀`);
    expect(Buffer.byteLength(unicodeLimit.text, 'utf8')).toBeLessThanOrEqual(1024);

    const accented = logger.truncateResponseBody(`${'x'.repeat(1023)}é`);
    expect(accented).toEqual({ text: 'x'.repeat(1023), truncated: true, byteLength: 1025, limitKb: 1 });
  });

  it('omits the body at zero while retaining HTTP response metadata', () => {
    bodyLimitKb = 0;
    const debugLine = logger.formatDebugResponse(200, 'OK', 'https://feed.test/index.json', 12, 'response body');

    expect(debugLine).toContain('HTTP response 200 OK');
    expect(debugLine).toContain('https://feed.test/index.json');
    expect(debugLine).toContain('12 ms');
    expect(debugLine).toContain('body 13 bytes (omitted; limit 0 KB)');
    expect(debugLine).not.toContain('response body');
  });

  it('floors fractional limits and falls back to 32 for invalid values', () => {
    bodyLimitKb = 1.9;
    expect(logger.getDebugResponseBodyLimitKb()).toBe(1);

    for (const invalidValue of ['invalid', Number.NaN, Number.POSITIVE_INFINITY]) {
      bodyLimitKb = invalidValue;
      expect(logger.getDebugResponseBodyLimitKb()).toBe(32);
    }

    bodyLimitKb = -3;
    expect(logger.getDebugResponseBodyLimitKb()).toBe(0);
    bodyLimitKb = 2048;
    expect(logger.getDebugResponseBodyLimitKb()).toBe(2048);
    bodyLimitKb = 6000;
    expect(logger.getDebugResponseBodyLimitKb()).toBe(5120);
  });

  it('routes NuGetDataParsingError to Error level and generic errors to log()', () => {
    level = LoggingLevel.Error;
    logger.logHandledError('parsing failed', new NuGetDataParsingError('malformed xml'));
    logger.logHandledError('generic failed at error level', new Error('boom'));

    expect(appendLine).toHaveBeenCalledTimes(1);
    expect(appendLine.mock.calls[0][0]).toContain('parsing failed');

    level = LoggingLevel.Information;
    logger.logHandledError('generic failed at information level', new Error('boom'));
    level = LoggingLevel.Debug;
    logger.logHandledError('generic failed at debug level', new Error('boom'));

    expect(appendLine).toHaveBeenCalledTimes(3);
    expect(appendLine.mock.calls[1][0]).toContain('generic failed at information level');
    expect(appendLine.mock.calls[2][0]).toContain('generic failed at debug level');
  });

  it('emits log, logError, and 2xx HTTP responses at Information level while suppressing HTTP debug', () => {
    level = LoggingLevel.Information;
    logger.log('info event');
    logger.logError('error event');
    logger.logHttpResponse(200, 'https://feed.test/index.json');
    logger.logHttpDebug('debug response body');

    expect(appendLine).toHaveBeenCalledTimes(3);
    expect(appendLine.mock.calls[0][0]).toContain('info event');
    expect(appendLine.mock.calls[1][0]).toContain('error event');
    expect(appendLine.mock.calls[2][0]).toContain('NuGet HTTP 200 https://feed.test/index.json');
  });
});
