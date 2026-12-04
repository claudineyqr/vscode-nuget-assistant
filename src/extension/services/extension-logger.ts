import * as vscode from 'vscode';
import { isNuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';

export enum LoggingLevel {
  None = 'None',
  Information = 'Information',
  Error = 'Error',
  Debug = 'Debug',
}

export class ExtensionLogger {
  public constructor(private readonly outputChannel: vscode.OutputChannel) {}

  public getLoggingLevel(): LoggingLevel {
    const configured = vscode.workspace
      .getConfiguration?.('nuget-assistant')
      ?.get<unknown>('loggingLevel', LoggingLevel.None);
    switch (configured) {
      case LoggingLevel.Information:
      case LoggingLevel.Error:
      case LoggingLevel.Debug:
        return configured;
      default:
        return LoggingLevel.None;
    }
  }

  public log(message: string): void {
    const level = this.getLoggingLevel();
    if (level === LoggingLevel.None || level === LoggingLevel.Error) {
      return;
    }
    this.appendLine(message);
  }

  public logError(message: string): void {
    if (this.getLoggingLevel() === LoggingLevel.None) {
      return;
    }
    this.appendLine(message);
  }

  public logHandledError(message: string, error: unknown): void {
    if (isNuGetDataParsingError(error)) {
      this.logError(message);
    } else {
      this.log(message);
    }
  }

  public logHttpDebug(message: string): void {
    if (this.getLoggingLevel() === LoggingLevel.Debug) {
      this.appendLine(`DEBUG ${message}`);
    }
  }

  public logHttpResponse(statusCode: number, sanitizedUrl: string): void {
    const message = `NuGet HTTP ${statusCode} ${sanitizedUrl}`;
    const level = this.getLoggingLevel();
    if (level === LoggingLevel.Information || level === LoggingLevel.Debug) {
      this.appendLine(message);
    } else if (statusCode < 200 || statusCode >= 300) {
      this.logError(message);
    }
  }

  public getDebugResponseBodyLimitKb(): number {
    const configured = vscode.workspace
      .getConfiguration?.('nuget-assistant')
      ?.get<unknown>('debugResponseBodyLimitKb', 32);
    if (typeof configured !== 'number' || !Number.isFinite(configured)) {
      return 32;
    }
    return Math.max(0, Math.min(5120, Math.floor(configured)));
  }

  public truncateResponseBody(body: string): { text: string; truncated: boolean; byteLength: number; limitKb: number } {
    const bytes = Buffer.from(body, 'utf8');
    const limitKb = this.getDebugResponseBodyLimitKb();
    const limitBytes = limitKb * 1024;
    const truncated = bytes.length > limitBytes;
    let text = truncated ? bytes.subarray(0, limitBytes).toString('utf8') : body;
    while (truncated && Buffer.byteLength(text, 'utf8') > limitBytes) {
      text = text.slice(0, -1);
    }
    return { text, truncated, byteLength: bytes.length, limitKb };
  }

  public formatDebugResponse(
    statusCode: number,
    statusMessage: string | undefined,
    sanitizedUrl: string,
    durationMs: number,
    body: string
  ): string {
    const loggedBody = this.truncateResponseBody(body);
    const bodyDetails = loggedBody.limitKb === 0
      ? `body ${loggedBody.byteLength} bytes (omitted; limit 0 KB)`
      : `body ${loggedBody.byteLength} bytes${loggedBody.truncated ? ` (truncated to ${loggedBody.limitKb} KB)` : ''}:\n${loggedBody.text}`;
    return `HTTP response ${statusCode} ${statusMessage ?? ''} from ${sanitizedUrl} in ${durationMs} ms; ${bodyDetails}`;
  }

  private appendLine(message: string): void {
    this.outputChannel.appendLine(`[${new Date().toISOString()}] ${message}`);
  }
}
