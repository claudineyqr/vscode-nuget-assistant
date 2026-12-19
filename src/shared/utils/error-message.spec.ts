import { formatErrorMessage, sanitizeUrl } from './error-message';

describe('formatErrorMessage', () => {
  it('redacts credentials from URLs', () => {
    const result = formatErrorMessage('Request failed at https://user:password@feed.example.test/index.json?api_key=secret');

    expect(result).not.toContain('user');
    expect(result).not.toContain('password');
    expect(result).not.toContain('secret');
    expect(result).toContain('https://feed.example.test/index.json?api_key=%5Bredacted%5D');
  });

  it('redacts authorization and token assignments in error text', () => {
    const result = formatErrorMessage('Bearer abc123 access_token=secret refresh-token:private api-key=key123');

    expect(result).not.toContain('abc123');
    expect(result).not.toContain('secret');
    expect(result).not.toContain('private');
    expect(result).not.toContain('key123');
    expect(result).toContain('Bearer [redacted]');
  });

  it('includes the type name when an Error subclass has no message', () => {
    class NetworkError extends Error {
      constructor() {
        super(' ');
        this.name = 'NetworkError';
      }
    }

    expect(formatErrorMessage(new NetworkError())).toBe('NetworkError');
  });

  it('redacts Basic credentials and password, secret, authorization, and token assignments', () => {
    const result = formatErrorMessage(
      'Basic dXNlcjpwYXNz password=my-pass secret:my-secret authorization=my-auth token=my-token'
    );

    expect(result).toContain('Basic [redacted]');
    expect(result).toContain('password=[redacted]');
    expect(result).toContain('secret=[redacted]');
    expect(result).toContain('authorization=[redacted]');
    expect(result).toContain('token=[redacted]');
    expect(result).not.toContain('dXNlcjpwYXNz');
    expect(result).not.toContain('my-pass');
    expect(result).not.toContain('my-secret');
    expect(result).not.toContain('my-auth');
    expect(result).not.toContain('my-token');
  });

  it('redacts sensitive query parameters in malformed URLs via sanitizeUrl fallback', () => {
    const result = sanitizeUrl(
      'not a valid url?token=tok123&password=pw123&secret=sec123&signature=sig123&key=key123&page=2'
    );

    expect(result).toBe(
      'not a valid url?token=[redacted]&password=[redacted]&secret=[redacted]&signature=[redacted]&key=[redacted]&page=2'
    );
  });
});
