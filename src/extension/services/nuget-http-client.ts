import * as dns from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import * as vscode from 'vscode';
import { NuGetHttpResponseMessage } from '../../shared/models/extension-message';
import { PackageSource } from '../../shared/models/package-source';
import { NuGetHttpRequestMessage } from '../../shared/models/ui-message';
import { formatErrorMessage, sanitizeUrl } from '../../shared/utils/error-message';
import { ExtensionLogger, LoggingLevel } from './extension-logger';
import { decodeNuGetResponseBody } from './nuget-response';
import {
  assertHttpCredentialsAllowed,
  createPinnedAddressLookup,
  nugetHttpRequestSchema,
  parseHttpUrl,
  parseRedirectUrl,
  selectRequestAddress,
  shouldSendSourceAuthorization,
} from './security-validation';

const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const CANCELLED_MESSAGE = 'NuGet request cancelled.';

interface HttpTextResult {
  statusCode: number;
  statusMessage?: string;
  body: string;
}

export class NuGetHttpClient {
  private readonly activeRequests = new Map<string, AbortController>();

  public constructor(private readonly logger: ExtensionLogger) {}

  public async handleRequest(
    message: NuGetHttpRequestMessage,
    configuredSources: PackageSource[],
    postMessage: (payload: NuGetHttpResponseMessage) => unknown
  ): Promise<void> {
    const parsed = nugetHttpRequestSchema.safeParse(message);
    const sourceUrl = parsed.success ? parseHttpUrl(parsed.data.sourceUrl) : undefined;
    const configuredSource = parsed.success
      ? configuredSources.find((source) => source.url === parsed.data.sourceUrl)
      : undefined;

    if (!parsed.success || !sourceUrl || !configuredSource) {
      if (typeof message.requestId === 'string' && message.requestId.length <= 128) {
        postMessage({ type: 'nuget-http-response', requestId: message.requestId, statusCode: 0, error: 'Invalid NuGet request.' });
      }
      return;
    }

    const { requestId, url: requestedUrl, headers } = parsed.data;
    const controller = new AbortController();
    this.activeRequests.set(requestId, controller);
    try {
      const response = await this.requestText(
        requestedUrl,
        sourceUrl,
        headers,
        controller.signal,
        configuredSource.authorizationHeader
      );
      if (controller.signal.aborted) {
        return;
      }
      postMessage({ type: 'nuget-http-response', requestId, ...response });
      this.logger.logHttpResponse(response.statusCode, sanitizeUrl(message.url));
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      const details = formatErrorMessage(error);
      postMessage({ type: 'nuget-http-response', requestId, statusCode: 0, error: details });
      this.logger.logError(`NuGet HTTP failed in ${sanitizeUrl(message.url)}: ${details}`);
    } finally {
      if (this.activeRequests.get(requestId) === controller) {
        this.activeRequests.delete(requestId);
      }
    }
  }

  public cancelAll(): void {
    const controllers = Array.from(this.activeRequests.values());
    this.activeRequests.clear();
    for (const controller of controllers) {
      controller.abort(new Error(CANCELLED_MESSAGE));
    }
  }

  public requestText(
    initialUrl: URL,
    sourceUrl: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
    authorizationHeader?: string
  ): Promise<HttpTextResult> {
    return this.requestHop(initialUrl, sourceUrl, headers, signal, {
      authorizationHeader,
      originalOrigin: initialUrl.origin,
      authorizationAllowed: initialUrl.origin === sourceUrl.origin,
      redirects: 0,
    });
  }

  private async requestHop(
    currentUrl: URL,
    sourceUrl: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
    context: {
      authorizationHeader?: string;
      originalOrigin: string;
      authorizationAllowed: boolean;
      redirects: number;
    }
  ): Promise<HttpTextResult> {
    throwIfAborted(signal);
    if (context.redirects > MAX_REDIRECTS) {
      throw new Error('Too many redirects while contacting the NuGet source.');
    }

    const sameOriginAsSource = currentUrl.origin === sourceUrl.origin;
    const sendAuthorization = Boolean(
      context.authorizationHeader &&
      currentUrl.origin === context.originalOrigin &&
      shouldSendSourceAuthorization(sourceUrl, currentUrl, context.authorizationAllowed)
    );
    const allowInsecureHttpCredentials = vscode.workspace
      .getConfiguration('nuget-assistant')
      .get<unknown>('allowInsecureHttpCredentials', false) === true;
    assertHttpCredentialsAllowed(currentUrl, sendAuthorization, allowInsecureHttpCredentials);

    const hostname = currentUrl.hostname.replace(/^\[|\]$/g, '');
    const addresses = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    throwIfAborted(signal);

    const selectedAddress = selectRequestAddress(addresses, sameOriginAsSource);
    if (!selectedAddress) {
      throw new Error('The NuGet source host could not be resolved.');
    }

    const hop = await this.performSingleGet(
      currentUrl,
      buildRequestHeaders(headers, sendAuthorization ? context.authorizationHeader : undefined),
      createPinnedAddressLookup(selectedAddress),
      signal
    );

    if (hop.redirectUrl) {
      return this.requestHop(hop.redirectUrl, sourceUrl, headers, signal, {
        ...context,
        authorizationAllowed: context.authorizationAllowed && hop.redirectUrl.origin === currentUrl.origin,
        redirects: context.redirects + 1,
      });
    }
    return hop.result!;
  }

  private performSingleGet(
    url: URL,
    requestHeaders: Record<string, string>,
    lookup: ReturnType<typeof createPinnedAddressLookup>,
    signal: AbortSignal
  ): Promise<{ redirectUrl?: URL; result?: HttpTextResult }> {
    const transport = url.protocol === 'https:' ? https : http;
    const sanitized = sanitizeUrl(url.toString());
    const startedAt = Date.now();
    this.logger.logHttpDebug(`HTTP GET ${sanitized}`);

    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error(CANCELLED_MESSAGE));
        return;
      }

      const request = transport.request(url, { method: 'GET', headers: requestHeaders, lookup, signal }, (response) => {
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

        void this.readAndDecodeResponse(response, request, sanitized, startedAt).then(
          (result) => resolve({ result }),
          reject
        );
      });

      const onAbort = () => request.destroy(new Error(CANCELLED_MESSAGE));
      signal.addEventListener('abort', onAbort, { once: true });
      request.on('close', () => signal.removeEventListener('abort', onAbort));
      request.on('error', (error) => {
        this.logger.logHttpDebug(`HTTP request failed for ${sanitized} in ${Date.now() - startedAt} ms: ${formatErrorMessage(error)}`);
        reject(error);
      });
      request.end();
    });
  }

  private async readAndDecodeResponse(
    response: http.IncomingMessage,
    request: http.ClientRequest,
    sanitizedUrl: string,
    startedAt: number
  ): Promise<HttpTextResult> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_RESPONSE_BYTES) {
        const limitError = new Error('NuGet source response exceeded the 5 MB limit.');
        request.destroy(limitError);
        throw limitError;
      }
      chunks.push(buffer);
    }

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

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error(CANCELLED_MESSAGE);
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
