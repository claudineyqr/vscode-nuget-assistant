jest.mock('node:dns', () => {
  const actual = jest.requireActual('node:dns');
  return { ...actual, promises: { ...actual.promises, lookup: jest.fn() } };
});
jest.mock('node:http', () => ({ ...jest.requireActual('node:http'), request: jest.fn() }));
jest.mock('node:https', () => ({ ...jest.requireActual('node:https'), request: jest.fn() }));

import * as dns from 'node:dns';
import { EventEmitter } from 'node:events';
import * as http from 'node:http';
import * as https from 'node:https';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';
import * as vscode from 'vscode';
import { ExtensionLogger, LoggingLevel } from './extension-logger';
import { NuGetHttpClient } from './nuget-http-client';

describe('NuGetHttpClient', () => {
  const getConfigurationDescriptor = Object.getOwnPropertyDescriptor(vscode.workspace, 'getConfiguration');
  const dnsLookup = dns.promises.lookup as jest.Mock;
  const httpRequest = http.request as unknown as jest.Mock;
  const httpsRequest = https.request as unknown as jest.Mock;
  const sourceUrl = 'https://packages.example/v3/index.json';
  const requestUrl = 'https://packages.example/query?q=Contoso';

  const makeLogger = (): ExtensionLogger => ({
    log: jest.fn(),
    logError: jest.fn(),
    logHandledError: jest.fn(),
    logHttpDebug: jest.fn(),
    logHttpResponse: jest.fn(),
    getLoggingLevel: jest.fn(() => LoggingLevel.None),
    getDebugResponseBodyLimitKb: jest.fn(() => 32),
    truncateResponseBody: jest.fn(),
    formatDebugResponse: jest.fn(() => 'debug'),
  } as unknown as ExtensionLogger);

  const mockResponseSequence = (
    transportMock: jest.Mock,
    responses: Array<{ statusCode: number; statusMessage: string; headers: Record<string, string>; body: string | Buffer }>
  ) => {
    transportMock.mockImplementation((_url, _options, callback) => {
      const request = new EventEmitter() as EventEmitter & { end: jest.Mock; destroy: jest.Mock };
      request.destroy = jest.fn();
      request.end = jest.fn(() => {
        const responseData = responses.shift();
        if (!responseData) {
          throw new Error('Unexpected request');
        }
        const response = new PassThrough() as PassThrough & {
          statusCode: number;
          statusMessage: string;
          headers: Record<string, string>;
        };
        response.statusCode = responseData.statusCode;
        response.statusMessage = responseData.statusMessage;
        response.headers = responseData.headers;
        callback(response);
        if (responseData.statusCode === 200) {
          response.end(Buffer.isBuffer(responseData.body) ? responseData.body : Buffer.from(responseData.body));
        } else {
          response.end();
        }
        request.emit('close');
      });
      return request;
    });
  };

  beforeEach(() => {
    dnsLookup.mockReset().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    httpRequest.mockReset();
    httpsRequest.mockReset();
    Object.defineProperty(vscode.workspace, 'getConfiguration', {
      configurable: true,
      value: jest.fn(() => ({ get: (_key: string, fallback: unknown) => fallback })),
    });
  });

  afterAll(() => {
    if (getConfigurationDescriptor) {
      Object.defineProperty(vscode.workspace, 'getConfiguration', getConfigurationDescriptor);
    } else {
      delete (vscode.workspace as unknown as Record<string, unknown>)['getConfiguration'];
    }
  });

  it('aborts in-flight requests and destroys active connections on cancelAll', async () => {
    const client = new NuGetHttpClient(makeLogger());
    const destroy = jest.fn();
    let resolveDns: ((value: unknown) => void) | undefined;
    dnsLookup.mockReturnValueOnce(new Promise((resolve) => { resolveDns = resolve; }));
    httpsRequest.mockImplementationOnce(() => {
      const req = new EventEmitter() as EventEmitter & { end: jest.Mock; destroy: jest.Mock };
      req.end = jest.fn();
      req.destroy = destroy;
      return req;
    });

    const postMessage = jest.fn();
    const pendingDns = client.handleRequest(
      { command: 'nuget-http-request', requestId: 'req-dns', url: requestUrl, sourceUrl, headers: { accept: 'application/json' } },
      [{ name: 'Private', url: sourceUrl, authorizationHeader: undefined }],
      postMessage
    );
    const pendingConn = client.handleRequest(
      { command: 'nuget-http-request', requestId: 'req-conn', url: requestUrl, sourceUrl, headers: { accept: 'application/json' } },
      [{ name: 'Private', url: sourceUrl, authorizationHeader: undefined }],
      postMessage
    );
    await Promise.resolve();
    await Promise.resolve();

    client.cancelAll();
    resolveDns?.([{ address: '93.184.216.34', family: 4 }]);
    await pendingDns;
    void pendingConn;

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('sends valid requests through the configured feed and returns the response', async () => {
    const client = new NuGetHttpClient(makeLogger());
    const postMessage = jest.fn();
    mockResponseSequence(httpsRequest, [{ statusCode: 200, statusMessage: 'OK', headers: {}, body: '{"ok":true}' }]);

    await client.handleRequest(
      { command: 'nuget-http-request', requestId: 'request-1', url: requestUrl, sourceUrl, headers: { accept: 'application/json' } },
      [{ name: 'Private', url: sourceUrl, authorizationHeader: 'Basic secret' }],
      postMessage
    );

    expect(postMessage).toHaveBeenCalledWith({
      type: 'nuget-http-response',
      requestId: 'request-1',
      statusCode: 200,
      statusMessage: 'OK',
      body: '{"ok":true}',
    });
  });

  it('rejects requests for an unconfigured feed without touching the network', async () => {
    const client = new NuGetHttpClient(makeLogger());
    const postMessage = jest.fn();

    await client.handleRequest(
      { command: 'nuget-http-request', requestId: 'request-1', url: requestUrl, sourceUrl: 'https://unknown.example/index.json', headers: { accept: 'application/json' } },
      [{ name: 'Private', url: sourceUrl, authorizationHeader: 'Basic secret' }],
      postMessage
    );

    expect(dnsLookup).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'nuget-http-response',
      requestId: 'request-1',
      statusCode: 0,
    }));
  });

  it('returns request failures to the caller', async () => {
    const client = new NuGetHttpClient(makeLogger());
    const postMessage = jest.fn();
    dnsLookup.mockRejectedValueOnce(new Error('connection refused'));

    await client.handleRequest(
      { command: 'nuget-http-request', requestId: 'request-1', url: requestUrl, sourceUrl, headers: { accept: 'application/json' } },
      [{ name: 'Private', url: sourceUrl, authorizationHeader: 'Basic secret' }],
      postMessage
    );

    expect(postMessage).toHaveBeenCalledWith({
      type: 'nuget-http-response',
      requestId: 'request-1',
      statusCode: 0,
      error: 'connection refused',
    });
  });

  it('blocks credentialed HTTP requests before DNS or transport access by default', async () => {
    const client = new NuGetHttpClient(makeLogger());

    await expect(client.requestText(
      new URL('http://packages.example/query'),
      new URL('http://packages.example/index.json'),
      {},
      new AbortController().signal,
      'Basic secret'
    )).rejects.toThrow('HTTP requests with NuGet source credentials are disabled');

    expect(dnsLookup).not.toHaveBeenCalled();
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('rejects a NuGet service URL that resolves to a private address', async () => {
    const client = new NuGetHttpClient(makeLogger());
    dnsLookup.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);

    await expect(client.requestText(
      new URL('https://metadata.example.test/service-index.json'),
      new URL(sourceUrl),
      {},
      new AbortController().signal
    )).rejects.toThrow('local or private network address');

    expect(httpsRequest).not.toHaveBeenCalled();
  });

  it('stops aborted requests and redirect chains beyond the allowed limit', async () => {
    const client = new NuGetHttpClient(makeLogger());
    const url = new URL('https://packages.example/query');
    const aborted = new AbortController();
    aborted.abort();

    await expect(client.requestText(url, new URL(sourceUrl), {}, aborted.signal))
      .rejects.toThrow('request cancelled');

    mockResponseSequence(httpsRequest, Array.from({ length: 6 }, (_, index) => ({
      statusCode: 302,
      statusMessage: 'Found',
      headers: { location: `https://packages.example/hop-${index + 1}` },
      body: '',
    })));

    await expect(client.requestText(url, new URL(sourceUrl), {}, new AbortController().signal))
      .rejects.toThrow('Too many redirects');
  });

  it('drops source authorization after a redirect to another origin', async () => {
    const client = new NuGetHttpClient(makeLogger());
    mockResponseSequence(httpsRequest, [
      { statusCode: 302, statusMessage: 'Found', headers: { location: 'https://cdn.example.test/package.json' }, body: '' },
      { statusCode: 200, statusMessage: 'OK', headers: {}, body: '{"versions":[]}' },
    ]);

    const response = await client.requestText(
      new URL('https://packages.example/query'),
      new URL('https://packages.example/index.json'),
      { accept: 'application/json', authorization: 'webview supplied value', 'x-ignore': 'value' },
      new AbortController().signal,
      'Basic configured-secret'
    );

    expect(response).toEqual({ statusCode: 200, statusMessage: 'OK', body: '{"versions":[]}' });
    expect(httpsRequest).toHaveBeenCalledTimes(2);
    expect((httpsRequest.mock.calls[0][1] as { headers: Record<string, string> }).headers).toEqual({
      accept: 'application/json',
      'accept-encoding': 'gzip',
      authorization: 'Basic configured-secret',
    });
    expect((httpsRequest.mock.calls[1][1] as { headers: Record<string, string> }).headers).toEqual({
      accept: 'application/json',
      'accept-encoding': 'gzip',
    });
    expect(dnsLookup).toHaveBeenCalledTimes(2);
  });

  it('destroys the request and rejects when a streaming response exceeds the 5 MB raw limit', async () => {
    const client = new NuGetHttpClient(makeLogger());
    const destroy = jest.fn();
    httpsRequest.mockImplementationOnce((_url, _options, callback) => {
      const request = new EventEmitter() as EventEmitter & { end: jest.Mock; destroy: jest.Mock };
      request.destroy = destroy;
      request.end = jest.fn(() => {
        const response = new PassThrough() as PassThrough & {
          statusCode: number;
          statusMessage: string;
          headers: Record<string, string>;
        };
        response.statusCode = 200;
        response.statusMessage = 'OK';
        response.headers = {};
        callback(response);
        response.write(Buffer.alloc(3 * 1024 * 1024, 'a'));
        response.end(Buffer.alloc(3 * 1024 * 1024, 'b'));
        request.emit('close');
      });
      return request;
    });

    await expect(client.requestText(
      new URL(requestUrl),
      new URL(sourceUrl),
      {},
      new AbortController().signal
    )).rejects.toThrow('NuGet source response exceeded the 5 MB limit.');

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(destroy.mock.calls[0][0]).toBeInstanceOf(Error);
    expect((destroy.mock.calls[0][0] as Error).message).toBe('NuGet source response exceeded the 5 MB limit.');
  });

  it('rejects gzip responses that exceed the 5 MB limit after decompression', async () => {
    const client = new NuGetHttpClient(makeLogger());
    const gzippedBomb = gzipSync(Buffer.alloc(5 * 1024 * 1024 + 1, 'a'));
    mockResponseSequence(httpsRequest, [
      { statusCode: 200, statusMessage: 'OK', headers: { 'content-encoding': 'gzip' }, body: gzippedBomb },
    ]);

    await expect(client.requestText(
      new URL(requestUrl),
      new URL(sourceUrl),
      {},
      new AbortController().signal
    )).rejects.toThrow('NuGet source response exceeded the 5 MB limit after decompression.');
  });

  it('does not re-attach source authorization after a cross-origin redirect returns to the original origin', async () => {
    const client = new NuGetHttpClient(makeLogger());
    mockResponseSequence(httpsRequest, [
      { statusCode: 302, statusMessage: 'Found', headers: { location: 'https://cdn.example.test/bounce' }, body: '' },
      { statusCode: 302, statusMessage: 'Found', headers: { location: 'https://packages.example/final' }, body: '' },
      { statusCode: 200, statusMessage: 'OK', headers: {}, body: '{"ok":true}' },
    ]);

    const response = await client.requestText(
      new URL('https://packages.example/query'),
      new URL('https://packages.example/index.json'),
      { accept: 'application/json' },
      new AbortController().signal,
      'Basic configured-secret'
    );

    expect(response).toEqual({ statusCode: 200, statusMessage: 'OK', body: '{"ok":true}' });
    expect(httpsRequest).toHaveBeenCalledTimes(3);
    expect((httpsRequest.mock.calls[0][1] as { headers: Record<string, string> }).headers).toHaveProperty(
      'authorization',
      'Basic configured-secret'
    );
    expect((httpsRequest.mock.calls[1][1] as { headers: Record<string, string> }).headers).not.toHaveProperty('authorization');
    expect((httpsRequest.mock.calls[2][1] as { headers: Record<string, string> }).headers).not.toHaveProperty('authorization');
  });

  it('allows credentialed HTTP requests when allowInsecureHttpCredentials is enabled', async () => {
    Object.defineProperty(vscode.workspace, 'getConfiguration', {
      configurable: true,
      value: jest.fn(() => ({
        get: (key: string, fallback: unknown) => (key === 'allowInsecureHttpCredentials' ? true : fallback),
      })),
    });
    const client = new NuGetHttpClient(makeLogger());
    mockResponseSequence(httpRequest, [{ statusCode: 200, statusMessage: 'OK', headers: {}, body: '{"ok":true}' }]);

    const response = await client.requestText(
      new URL('http://packages.example/query'),
      new URL('http://packages.example/index.json'),
      { accept: 'application/json' },
      new AbortController().signal,
      'Basic secret'
    );

    expect(response).toEqual({ statusCode: 200, statusMessage: 'OK', body: '{"ok":true}' });
    expect(httpRequest).toHaveBeenCalledTimes(1);
    expect((httpRequest.mock.calls[0][1] as { headers: Record<string, string> }).headers).toHaveProperty(
      'authorization',
      'Basic secret'
    );
  });

  it('permits a private IP address when contacting the same origin as the configured source', async () => {
    const client = new NuGetHttpClient(makeLogger());
    dnsLookup.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
    mockResponseSequence(httpsRequest, [{ statusCode: 200, statusMessage: 'OK', headers: {}, body: '{"local":true}' }]);

    const response = await client.requestText(
      new URL(requestUrl),
      new URL(sourceUrl),
      {},
      new AbortController().signal
    );

    expect(response).toEqual({ statusCode: 200, statusMessage: 'OK', body: '{"local":true}' });
    expect(httpsRequest).toHaveBeenCalledTimes(1);
  });
});
