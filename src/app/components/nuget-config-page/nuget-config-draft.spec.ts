import {
  computeDraftSignature,
  DEFAULT_SOURCE_FORM_VALUE,
  resolveSourceDraft,
  toSourceDraft,
  toSourceUpdates,
} from './nuget-config-draft';

describe('nuget-config-draft', () => {
  it('maps sources to drafts and back to updates', () => {
    const draft = toSourceDraft({
      name: 'nuget.org',
      url: 'https://api.nuget.org/v3/index.json',
      enabled: true,
      hasPassword: false,
    });

    expect(toSourceUpdates([draft])).toEqual([
      {
        name: 'nuget.org',
        url: 'https://api.nuget.org/v3/index.json',
        enabled: true,
        originalName: 'nuget.org',
        credentials: undefined,
      },
    ]);
  });

  it('validates incomplete credentials and handles keep, replace, and remove transitions', () => {
    const incompleteUser = resolveSourceDraft(
      { ...DEFAULT_SOURCE_FORM_VALUE, name: 'Feed', url: 'https://feed.test', password: 'secret' },
      undefined,
      true
    );
    expect(incompleteUser).toEqual({ ok: false, field: 'username', error: { credentialsIncomplete: true } });

    const missingPass = resolveSourceDraft(
      { ...DEFAULT_SOURCE_FORM_VALUE, name: 'Feed', url: 'https://feed.test', username: 'alice' },
      undefined,
      true
    );
    expect(missingPass).toEqual({ ok: false, field: 'password', error: { passwordRequired: true } });

    const replaced = resolveSourceDraft(
      { ...DEFAULT_SOURCE_FORM_VALUE, name: 'Feed', url: 'https://feed.test', username: 'alice', password: 'secret' },
      undefined,
      true
    );
    expect(replaced).toMatchObject({ ok: true, draft: { credentialAction: 'replace', username: 'alice', password: 'secret', hasPassword: true } });

    const existing = toSourceDraft({
      name: 'Feed',
      url: 'https://feed.test',
      enabled: true,
      username: 'alice',
      hasPassword: true,
    });
    const removed = resolveSourceDraft(
      { ...DEFAULT_SOURCE_FORM_VALUE, name: 'Feed', url: 'https://feed.test', removeCredentials: true },
      existing,
      false
    );
    expect(removed).toMatchObject({ ok: true, draft: { credentialAction: 'remove', username: '', password: undefined, hasPassword: false } });
    expect(computeDraftSignature([existing])).not.toBe(computeDraftSignature([]));
  });
});
