import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { NuGetHttpResponseMessage } from '../../shared/models/extension-message';
import { NuGetHttpRequestMessage, UIMessage } from '../../shared/models/ui-message';
import { formatErrorMessage } from '../../shared/utils/error-message';

declare function acquireVsCodeApi(): { postMessage(message: UIMessage): void };
const vscode = acquireVsCodeApi();

@Injectable({
  providedIn: 'root',
})
export class VscodeService {
  private requestId = 0;

  public postMessage(message: UIMessage) {
    vscode.postMessage(message);
  }

  public postMessages(messages: UIMessage[]) {
    messages.forEach((m) => this.postMessage(m));
  }

  public requestText(url: string, sourceUrl: string, headers: Record<string, string>): Observable<string> {
    return new Observable<string>((subscriber) => {
      const requestId = `nuget-${Date.now()}-${++this.requestId}`;
      const onMessage = (event: MessageEvent) => {
        if (event.origin !== globalThis.location.origin) {
          return;
        }
        const response = event.data as Partial<NuGetHttpResponseMessage> | undefined;
        if (response?.type !== 'nuget-http-response' || response.requestId !== requestId) {
          return;
        }
        window.removeEventListener('message', onMessage);
        const statusCode = response.statusCode;
        if (response.error || (statusCode !== undefined && (statusCode < 200 || statusCode >= 300))) {
          const status = statusCode ? `HTTP ${statusCode} ${response.statusMessage ?? ''}`.trim() : 'network error';
          subscriber.error(new Error(`${status}: ${formatErrorMessage(response.error ?? 'request failed')}`));
          return;
        }
        subscriber.next(String(response.body ?? ''));
        subscriber.complete();
      };

      window.addEventListener('message', onMessage);
      this.postMessage({ command: 'nuget-http-request', requestId, url, sourceUrl, headers } as NuGetHttpRequestMessage);
      return () => window.removeEventListener('message', onMessage);
    });
  }
}
