import * as dns from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import * as vscode from 'vscode';
import { PackageSource } from '../../shared/models/package-source';
import { NuGetHttpRequestMessage } from '../../shared/models/ui-message';
import { formatErrorMessage, sanitizeUrl } from '../../shared/utils/error-message';
import { ExtensionLogger, LoggingLevel } from './extension-logger';
import { decodeNuGetResponseBody } from './nuget-response';
import {
  assertHttpCredentialsAllowed,
  createPinnedAddressLookup,
  isValidRequestHeaders,
  parseHttpUrl,
  selectRequestAddress,
  shouldSendSourceAuthorization,
} from './security-validation';

const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

export interface NuGetHttpResponsePayload {
  type: 'nuget-http-response';
  requestId: string;
  statusCode: number;
  statusMessage?: string;
  body?: string;
  error?: string;
}

export interface ActiveNuGetRequest {
  cancelled: boolean;
  connections: Set<http.ClientRequest>;
}

interface HttpTextResult {
  statusCode: number;
  statusMessage?: string;
  body: string;
}

export class NuGetHttpClient {
  private readonly activeRequests = new Map<string, ActiveNuGetRequest>();

  public constructor(private readonly logger: ExtensionLogger) {}

  public async handleRequest(
    message: NuGetHttpRequestMessage,
    configuredSources: PackageSource[],
    postMessage: (payload: NuGetHttpResponsePayload) => unknown
  ): Promise<void> {
    const requestedUrl = parseHttpUrl(message.url);
    const sourceUrl = parseHttpUrl(message.sourceUrl);
    const configuredSource = configuredSources.find((source) => source.url === message.sourceUrl);
    if (
      typeof message.requestId !== 'string' || message.requestId.length > 128 ||
      !requestedUrl || !sourceUrl || !isValidRequestHeaders(message.headers) || !configuredSource
    ) {
      if (typeof message.requestId === 'string' && message.requestId.length <= 128) {
        postMessage({ type: 'nuget-http-response', requestId: message.requestId, statusCode: 0, error: 'Invalid NuGet request.' });
      }
      return;
    }

    const activeRequest: ActiveNuGetRequest = { cancelled: false, connections: new Set() };
    this.activeRequests.set(message.requestId, activeRequest);
    try {
      const response = await this.requestText(requestedUrl, sourceUrl, message.headers, activeRequest, configuredSource.authorizationHeader);
      if (activeRequest.cancelled) {
        return;
      }
      postMessage({ type: 'nuget-http-response', requestId: message.requestId, ...response });
      this.logger.logHttpResponse(response.statusCode, sanitizeUrl(message.url));
    } catch (error) {
      if (activeRequest.cancelled) {
        return;
      }
      const details = formatErrorMessage(error);
      postMessage({ type: 'nuget-http-response', requestId: message.requestId, statusCode: 0, error: details });
      this.logger.logError(`NuGet HTTP failed in ${sanitizeUrl(message.url)}: ${details}`);
    } finally {
      if (this.activeRequests.get(message.requestId) === activeRequest) {
        this.activeRequests.delete(message.requestId);
      }
    }
  }

  public cancelAll(): void {
    for (const activeRequest of this.activeRequests.values()) {
      activeRequest.cancelled = true;
      for (const connection of activeRequest.connections) {
        connection.destroy(new Error('NuGet request cancelled.'));
      }
      activeRequest.connections.clear();
    }
    this.activeRequests.clear();
  }

  public async requestText(
    initialUrl: URL,
    sourceUrl: URL,
    headers: Record<string, string>,
    activeRequest: ActiveNuGetRequest,
    authorizationHeader?: string
  ): Promise<HttpTextResult> {
    let currentUrl = initialUrl;
    const originalOrigin = initialUrl.origin;
    let authorizationAllowed = initialUrl.origin === sourceUrl.origin;

    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      if (activeRequest.cancelled) {
        throw new Error('NuGet request cancelled.');
      }

      const sameOriginAsSource = currentUrl.origin === sourceUrl.origin;
      const sendAuthorization = Boolean(
        authorizationHeader &&
        currentUrl.origin === originalOrigin &&
        shouldSendSourceAuthorization(sourceUrl, currentUrl, authorizationAllowed)
      );
      const allowInsecureHttpCredentials = vscode.workspace
        .getConfiguration('nuget-assistant')
        .get<unknown>('allowInsecureHttpCredentials', false) === true;
      assertHttpCredentialsAllowed(currentUrl, sendAuthorization, allowInsecureHttpCredentials);

      const hostname = currentUrl.hostname.replace(/^\[|\]$/g, '');
      const addresses = await dns.promises.lookup(hostname, { all: true, verbatim: true });
      if (activeRequest.cancelled) {
        throw new Error('NuGet request cancelled.');
      }
      const selectedAddress = selectRequestAddress(addresses, sameOriginAsSource);
      if (!selectedAddress) {
        throw new Error('The NuGet source host could not be resolved.');
      }

      const hop = await this.performSingleGet(
        currentUrl,
        buildRequestHeaders(headers, sendAuthorization ? authorizationHeader : undefined),
        createPinnedAddressLookup(selectedAddress),
        activeRequest
      );

      if (hop.redirectUrl) {
        authorizationAllowed = authorizationAllowed && hop.redirectUrl.origin === currentUrl.origin;
        currentUrl = hop.redirectUrl;
        continue;
      }
      return hop.result!;
    }

    throw new Error('Too many redirects while contacting the NuGet source.');
  }

  private performSingleGet(
    url: URL,
    requestHeaders: Record<string, string>,
    lookup: ReturnType<typeof createPinnedAddressLookup>,
    activeRequest: ActiveNuGetRequest
  ): Promise<{ redirectUrl?: URL; result?: HttpTextResult }> {
    const transport = url.protocol === 'https:' ? https : http;
    const sanitized = sanitizeUrl(url.toString());
    const startedAt = Date.now();
    this.logger.logHttpDebug(`HTTP GET ${sanitized}`);

    return new Promise((resolve, reject) => {
      const request = transport.request(url, { method: 'GET', headers: requestHeaders, lookup }, (response) => {
        const statusCode = response.statusCode ?? 0;
        const location = response.headers.location;
        if (location && REDIRECT_STATUS_CODES.has(statusCode)) {
          this.logger.logHttpDebug(
            `HTTP response ${statusCode} ${response.statusMessage ?? ''} from ${sanitized} in ${Date.now() - startedAt} ms; redirecting.`.trim()
          );
          response.resume();
          const redirectUrl = parseRedirectUrl(location, url);
          if (!redirectUrl) {
            reject(new Error('The NuGet source returned an invalid redirect URL.'));
            return;
          }
          resolve({ redirectUrl });
          return;
        }

        this.readAndDecodeResponse(response, request, sanitized, startedAt).then(
          (result) => resolve({ result }),
          reject
        );
      });

      activeRequest.connections.add(request);
      request.on('close', () => activeRequest.connections.delete(request));
      request.on('error', (error) => {
        this.logger.logHttpDebug(`HTTP request failed for ${sanitized} in ${Date.now() - startedAt} ms: ${formatErrorMessage(error)}`);
        reject(error);
      });
      request.end();
    });
  }

  private readAndDecodeResponse(
    response: http.IncomingMessage,
    request: http.ClientRequest,
    sanitizedUrl: string,
    startedAt: number
  ): Promise<HttpTextResult> {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > MAX_RESPONSE_BYTES) {
          request.destroy(new Error('NuGet source response exceeded the 5 MB limit.'));
          return;
        }
        chunks.push(buffer);
      });
      response.on('end', () => {
        void this.finishResponse(response, chunks, sanitizedUrl, startedAt).then(resolve, reject);
      });
    });
  }

  private async finishResponse(
    response: http.IncomingMessage,
    chunks: Buffer[],
    sanitizedUrl: string,
    startedAt: number
  ): Promise<HttpTextResult> {
    const decoded = await decodeNuGetResponseBody(Buffer.concat(chunks), response.headers['content-encoding']);
    if (decoded.length > MAX_RESPONSE_BYTES) {
      throw new Error('NuGet source response exceeded the 5 MB limit after decompression.');
    }
    const body = decoded.toString('utf8');
    if (this.logger.getLoggingLevel() === LoggingLevel.Debug) {
      this.logger.logHttpDebug(
        this.logger.formatDebugResponse(response.statusCode ?? 0, response.statusMessage, sanitizedUrl, Date.now() - startedAt, body)
      );
    }
    return { statusCode: response.statusCode ?? 0, statusMessage: response.statusMessage, body };
  }
}

function buildRequestHeaders(headers: Record<string, string>, authorizationHeader?: string): Record<string, string> {
  const result: Record<string, string> = { 'accept-encoding': 'gzip' };
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'accept') {
      result['accept'] = value;
    }
  }
  if (authorizationHeader) {
    result['authorization'] = authorizationHeader;
  }
  return result;
}

function parseRedirectUrl(location: string, baseUrl: URL): URL | undefined {
  try {
    const redirectUrl = new URL(location, baseUrl);
    if ((redirectUrl.protocol !== 'http:' && redirectUrl.protocol !== 'https:') || redirectUrl.username || redirectUrl.password) {
      return undefined;
    }
    return redirectUrl;
  } catch {
    return undefined;
  }
}
