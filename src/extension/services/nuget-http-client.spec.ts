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
import * as vscode from 'vscode';
import { sanitizeUrl } from '../../shared/utils/error-message';
import { ExtensionLogger, LoggingLevel } from './extension-logger';
import { ActiveNuGetRequest, NuGetHttpClient } from './nuget-http-client';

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
    responses: Array<{ statusCode: number; statusMessage: string; headers: Record<string, string>; body: string }>
  ) => {
    transportMock.mockImplementation((_url, _options, callback) => {
      const request = new EventEmitter() as EventEmitter & { end: jest.Mock; destroy: jest.Mock };
      request.destroy = jest.fn();
      request.end = jest.fn(() => {
        const responseData = responses.shift();
        if (!responseData) {
          throw new Error('Unexpected request');
        }
        const response = new EventEmitter() as EventEmitter & {
          statusCode: number;
          statusMessage: string;
          headers: Record<string, string>;
          resume: jest.Mock;
        };
        response.statusCode = responseData.statusCode;
        response.statusMessage = responseData.statusMessage;
        response.headers = responseData.headers;
        response.resume = jest.fn();
        callback(response);
        if (responseData.statusCode === 200) {
          response.emit('data', Buffer.from(responseData.body));
          response.emit('end');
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

  it('destroys every active connection and marks in-flight requests cancelled on cancelAll', async () => {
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
    const activeRequest: ActiveNuGetRequest = { cancelled: false, connections: new Set() };

    await expect(client.requestText(
      new URL('http://packages.example/query'),
      new URL('http://packages.example/index.json'),
      {},
      activeRequest,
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
      { cancelled: false, connections: new Set() }
    )).rejects.toThrow('local or private network address');

    expect(httpsRequest).not.toHaveBeenCalled();
  });

  it('stops cancelled requests and redirect chains beyond the allowed limit', async () => {
    const client = new NuGetHttpClient(makeLogger());
    const url = new URL('https://packages.example/query');

    await expect(client.requestText(url, new URL(sourceUrl), {}, { cancelled: true, connections: new Set() }))
      .rejects.toThrow('request cancelled');

    mockResponseSequence(httpsRequest, Array.from({ length: 6 }, (_, index) => ({
      statusCode: 302,
      statusMessage: 'Found',
      headers: { location: `https://packages.example/hop-${index + 1}` },
      body: '',
    })));

    await expect(client.requestText(url, new URL(sourceUrl), {}, { cancelled: false, connections: new Set() }))
      .rejects.toThrow('Too many redirects');
  });

  it('drops source authorization after a redirect to another origin', async () => {
    const client = new NuGetHttpClient(makeLogger());
    const activeRequest: ActiveNuGetRequest = { cancelled: false, connections: new Set() };
    mockResponseSequence(httpsRequest, [
      { statusCode: 302, statusMessage: 'Found', headers: { location: 'https://cdn.example.test/package.json' }, body: '' },
      { statusCode: 200, statusMessage: 'OK', headers: {}, body: '{"versions":[]}' },
    ]);

    const response = await client.requestText(
      new URL('https://packages.example/query'),
      new URL('https://packages.example/index.json'),
      { accept: 'application/json', authorization: 'webview supplied value', 'x-ignore': 'value' },
      activeRequest,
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
    expect(activeRequest.connections.size).toBe(0);
  });

  it('redacts URL credentials and sensitive query parameters via shared sanitizeUrl', () => {
    expect(sanitizeUrl('https://user:password@example.test/v3?api_key=secret&page=2'))
      .toBe('https://example.test/v3?api_key=%5Bredacted%5D&page=2');
    expect(sanitizeUrl('not a URL')).toBe('not a URL');
  });
});
