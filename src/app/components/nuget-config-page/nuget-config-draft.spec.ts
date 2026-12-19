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

  it('keeps an unknown stored password when updating only the username', () => {
    const existing = toSourceDraft({
      name: 'Private',
      url: 'https://private.test/v3/index.json',
      enabled: true,
      username: 'alice',
      hasPassword: true,
    });

    const result = resolveSourceDraft(
      { ...DEFAULT_SOURCE_FORM_VALUE, name: 'Private', url: 'https://private.test/v3/index.json', username: 'bob', password: '' },
      existing,
      false
    );

    expect(result).toEqual({
      ok: true,
      draft: expect.objectContaining({
        credentialAction: 'replace',
        username: 'bob',
        hasPassword: true,
        password: undefined,
      }),
    });
  });

  it('fails with credentialsIncomplete when clearing username and password without removeCredentials', () => {
    const existing = toSourceDraft({
      name: 'Private',
      url: 'https://private.test/v3/index.json',
      enabled: true,
      username: 'alice',
      password: 'secret',
      hasPassword: true,
    });

    const result = resolveSourceDraft(
      { ...DEFAULT_SOURCE_FORM_VALUE, name: 'Private', url: 'https://private.test/v3/index.json', username: '', password: '', removeCredentials: false },
      existing,
      false
    );

    expect(result).toEqual({ ok: false, field: 'username', error: { credentialsIncomplete: true } });
  });

  it('preserves existing credentialAction (keep vs replace) when re-editing without changing credentials', () => {
    const keptExisting = toSourceDraft({
      name: 'Private',
      url: 'https://private.test/v3/index.json',
      enabled: true,
      username: 'alice',
      password: 'secret',
      hasPassword: true,
    });

    const keptResult = resolveSourceDraft(
      { ...DEFAULT_SOURCE_FORM_VALUE, name: 'Private', url: 'https://private.test/v3/index.json?v=2', username: 'alice', password: 'secret' },
      keptExisting,
      false
    );
    expect(keptResult).toMatchObject({
      ok: true,
      draft: { credentialAction: 'keep', username: 'alice', password: 'secret', hasPassword: true },
    });

    const replacedExisting = { ...keptExisting, credentialAction: 'replace' as const, password: 'new-secret' };
    const replacedResult = resolveSourceDraft(
      { ...DEFAULT_SOURCE_FORM_VALUE, name: 'Private', url: 'https://private.test/v3/index.json?v=3', username: 'alice', password: 'new-secret' },
      replacedExisting,
      false
    );
    expect(replacedResult).toMatchObject({
      ok: true,
      draft: { credentialAction: 'replace', username: 'alice', password: 'new-secret', hasPassword: true },
    });
  });

  it('serializes credentials in toSourceUpdates for keep, replace, and remove actions', () => {
    const base = {
      name: 'Private',
      url: 'https://private.test/v3/index.json',
      enabled: true,
      originalName: 'Private',
    };

    const updates = toSourceUpdates([
      { ...base, username: 'alice', password: 'secret', hasPassword: true, credentialAction: 'keep' },
      { ...base, username: 'bob', password: 'new-secret', hasPassword: true, credentialAction: 'replace' },
      { ...base, username: '', password: undefined, hasPassword: false, credentialAction: 'remove' },
    ]);

    expect(updates.map((update) => update.credentials)).toEqual([
      { action: 'keep', username: undefined, password: undefined },
      { action: 'replace', username: 'bob', password: 'new-secret' },
      { action: 'remove', username: undefined, password: undefined },
    ]);
  });
});
