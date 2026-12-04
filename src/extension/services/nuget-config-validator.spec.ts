import { ExistingConfigContext, validateNuGetConfigUpdates } from './nuget-config-validator';

describe('validateNuGetConfigUpdates', () => {
  const baseContext: ExistingConfigContext = {
    existingSourceNames: new Set(['nuget.org', 'private']),
    existingPasswordSources: new Set(['private']),
  };

  it('validates and trims valid source updates including credential actions', () => {
    const result = validateNuGetConfigUpdates(
      [
        {
          name: '  nuget.org  ',
          url: ' https://api.nuget.org/v3/index.json ',
          enabled: true,
        },
        {
          name: 'Renamed',
          url: 'https://private.example/v3/index.json',
          enabled: false,
          originalName: 'Private',
          credentials: { action: 'replace', username: '  alice  ' },
        },
      ],
      baseContext
    );

    expect(result).toEqual([
      {
        name: 'nuget.org',
        url: 'https://api.nuget.org/v3/index.json',
        enabled: true,
        originalName: undefined,
        credentials: undefined,
      },
      {
        name: 'Renamed',
        url: 'https://private.example/v3/index.json',
        enabled: false,
        originalName: 'Private',
        credentials: { action: 'replace', username: 'alice', password: undefined },
      },
    ]);
  });

  it('rejects non-arrays, duplicates, missing originals, invalid URLs, and incomplete credentials', () => {
    expect(() => validateNuGetConfigUpdates('invalid', baseContext)).toThrow();
    expect(() => validateNuGetConfigUpdates([
      { name: 'Feed', url: 'https://a.test', enabled: true },
      { name: 'feed', url: 'https://b.test', enabled: true },
    ], baseContext)).toThrow(/already exists/);
    expect(() => validateNuGetConfigUpdates([
      { name: 'Feed', url: 'https://a.test', enabled: true, originalName: 'Unknown' },
    ], baseContext)).toThrow(/not found/);
    expect(() => validateNuGetConfigUpdates([
      { name: 'Feed', url: 'https://', enabled: true },
    ], baseContext)).toThrow(/not valid/);
    expect(() => validateNuGetConfigUpdates([
      { name: 'NewFeed', url: 'https://a.test', enabled: true, credentials: { action: 'replace', username: 'alice' } },
    ], baseContext)).toThrow(/credentials/);
    expect(() => validateNuGetConfigUpdates([
      { name: 'Feed', url: 'https://a.test', enabled: true, credentials: { action: 'invalid' } },
    ], baseContext)).toThrow();
  });
});
