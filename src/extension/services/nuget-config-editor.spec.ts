import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import NuGetConfigEditor from './nuget-config-editor';
import NuGetConfigLoader from './nuget-config-loader';

describe('NuGetConfigEditor', () => {
  let temporaryFolder: string;
  let appDataFolder: string;
  let projectFolder: string;
  let projectFilePath: string;
  let editor: NuGetConfigEditor;

  beforeEach(() => {
    temporaryFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'nuget-assistant-config-editor-'));
    appDataFolder = path.join(temporaryFolder, 'AppData');
    projectFolder = path.join(temporaryFolder, 'repo');
    fs.mkdirSync(projectFolder, { recursive: true });
    projectFilePath = path.join(projectFolder, 'project.csproj');
    fs.writeFileSync(projectFilePath, '', 'utf8');
    editor = new NuGetConfigEditor(new NuGetConfigLoader({ APPDATA: appDataFolder }));
  });

  afterEach(() => {
    fs.rmSync(temporaryFolder, { recursive: true, force: true });
  });

  const userConfigPath = (): string => path.join(appDataFolder, 'NuGet', 'NuGet.Config');

  const writeUserConfig = (content: string): void => {
    fs.mkdirSync(path.dirname(userConfigPath()), { recursive: true });
    fs.writeFileSync(userConfigPath(), content, 'utf8');
  };

  const readUserConfig = (): string => fs.readFileSync(userConfigPath(), 'utf8');

  it('lists the discovered configuration files and defaults to the user configuration', async () => {
    const snapshot = await editor.loadAsync(projectFilePath);

    expect(snapshot.selectedFilePath).toBe(userConfigPath());
    expect(snapshot.fileExists).toBe(false);
    expect(snapshot.sources).toEqual([]);
    expect(snapshot.files[0]).toEqual({ path: userConfigPath(), kind: 'user', exists: false });
  });

  it('lists only user-level configuration files when no project is provided', async () => {
    const projectConfigPath = path.join(projectFolder, 'NuGet.Config');
    writeUserConfig('<configuration></configuration>');
    fs.mkdirSync(path.dirname(projectConfigPath), { recursive: true });
    fs.writeFileSync(projectConfigPath, '<configuration></configuration>', 'utf8');

    const snapshot = await editor.loadAsync();

    expect(snapshot.selectedFilePath).toBe(userConfigPath());
    expect(snapshot.files.every((file) => file.kind !== 'project')).toBe(true);
  });

  it('loads sources, disabled state, and saved clear-text credentials', async () => {
    writeUserConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    <add key="Private" value="https://private.example/v3/index.json" protocolVersion="3" />
  </packageSources>
  <disabledPackageSources>
    <add key="Private" value="true" />
  </disabledPackageSources>
  <packageSourceCredentials>
    <Private>
      <add key="Username" value="user" />
      <add key="ClearTextPassword" value="secret" />
    </Private>
  </packageSourceCredentials>
</configuration>`);

    const snapshot = await editor.loadAsync(projectFilePath, userConfigPath());

    expect(snapshot.fileExists).toBe(true);
    expect(snapshot.sources).toEqual([
      { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true, hasPassword: false },
      {
        name: 'Private',
        url: 'https://private.example/v3/index.json',
        enabled: false,
        username: 'user',
        password: 'secret',
        hasPassword: true,
      },
    ]);
  });

  it('creates a missing configuration file with the managed sections', async () => {
    const snapshot = await editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true },
      {
        name: 'Private',
        url: 'https://private.example/v3/index.json',
        enabled: false,
        credentials: { action: 'replace', username: 'user', password: 'secret' },
      },
    ]);

    const text = readUserConfig();
    expect(text).toContain('<packageSources>');
    expect(text).toContain('key="nuget.org"');
    expect(text).toContain('value="https://private.example/v3/index.json"');
    expect(text).toContain('<disabledPackageSources>');
    expect(text).toContain('value="true"');
    expect(text).toContain('<Private>');
    expect(text).toContain('value="secret"');
    expect(snapshot.fileExists).toBe(true);
    expect(snapshot.sources.map((source) => source.name)).toEqual(['nuget.org', 'Private']);
    expect(snapshot.sources[1]).toMatchObject({ enabled: false, username: 'user', password: 'secret', hasPassword: true });
  });

  it('edits sources while preserving unrelated XML and existing attributes', async () => {
    writeUserConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <config>
    <add key="globalPackagesFolder" value="packages" />
  </config>
  <!-- keep this comment -->
  <packageSources>
    <add key="nuget.org" value="https://old.example/v3/index.json" protocolVersion="3" />
    <add key="remove-me" value="https://remove.example/v3/index.json" />
  </packageSources>
</configuration>`);

    const snapshot = await editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'nuget.org', url: 'https://new.example/v3/index.json', enabled: true },
    ]);

    const text = readUserConfig();
    expect(text).toContain('<config>');
    expect(text).toContain('globalPackagesFolder');
    expect(text).toContain('keep this comment');
    expect(text).toContain('protocolVersion="3"');
    expect(text).toContain('value="https://new.example/v3/index.json"');
    expect(text).not.toContain('remove-me');
    expect(snapshot.sources.map((source) => source.name)).toEqual(['nuget.org']);
  });

  it('persists the source and credential order supplied by the UI', async () => {
    writeUserConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="First" value="https://first.example/v3/index.json" />
    <add key="Second" value="https://second.example/v3/index.json" />
  </packageSources>
  <packageSourceCredentials>
    <First><add key="Username" value="first-user" /><add key="ClearTextPassword" value="first-pass" /></First>
    <Second><add key="Username" value="second-user" /><add key="ClearTextPassword" value="second-pass" /></Second>
  </packageSourceCredentials>
</configuration>`);

    const sources = [
      { name: 'Second', url: 'https://second.example/v3/index.json', enabled: true },
      { name: 'First', url: 'https://first.example/v3/index.json', enabled: true },
    ];
    const snapshot = await editor.saveAsync(projectFilePath, userConfigPath(), sources);

    expect(snapshot.sources.map((source) => source.name)).toEqual(['Second', 'First']);
    const text = readUserConfig();
    expect(text.indexOf('key="Second"')).toBeLessThan(text.indexOf('key="First"'));
    expect(text.indexOf('<Second>')).toBeLessThan(text.indexOf('<First>'));
  });

  it('renames a source and keeps its credentials and disabled state in sync', async () => {
    writeUserConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="Old" value="https://old.example/v3/index.json" />
  </packageSources>
  <disabledPackageSources>
    <add key="Old" value="true" />
  </disabledPackageSources>
  <packageSourceCredentials>
    <Old>
      <add key="Username" value="old-user" />
      <add key="ClearTextPassword" value="old-pass" />
    </Old>
  </packageSourceCredentials>
</configuration>`);

    await editor.saveAsync(projectFilePath, userConfigPath(), [
      {
        name: 'Renamed',
        url: 'https://renamed.example/v3/index.json',
        enabled: false,
        originalName: 'Old',
        credentials: { action: 'keep' },
      },
    ]);

    const text = readUserConfig();
    expect(text).toContain('key="Renamed"');
    expect(text).toContain('value="https://renamed.example/v3/index.json"');
    expect(text).toContain('<Renamed>');
    expect(text).toContain('value="old-user"');
    expect(text).toContain('value="old-pass"');
    expect(text).not.toContain('key="Old"');
    expect(text).not.toContain('<Old>');
    expect(text).toContain('<disabledPackageSources>');
  });

  it('replaces credentials for a source while keeping the password when blank', async () => {
    writeUserConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="Private" value="https://private.example/v3/index.json" />
  </packageSources>
  <packageSourceCredentials>
    <Private>
      <add key="Username" value="old-user" />
      <add key="ClearTextPassword" value="old-pass" />
    </Private>
  </packageSourceCredentials>
</configuration>`);

    await editor.saveAsync(projectFilePath, userConfigPath(), [
      {
        name: 'Private',
        url: 'https://private.example/v3/index.json',
        enabled: true,
        credentials: { action: 'replace', username: 'new-user', password: 'new-pass' },
      },
    ]);

    const replaced = readUserConfig();
    expect(replaced).toContain('value="new-user"');
    expect(replaced).toContain('value="new-pass"');
    expect(replaced).not.toContain('old-user');
    expect(replaced).not.toContain('old-pass');

    await editor.saveAsync(projectFilePath, userConfigPath(), [
      {
        name: 'Private',
        url: 'https://private.example/v3/index.json',
        enabled: true,
        credentials: { action: 'replace', username: 'new-user' },
      },
    ]);

    expect(readUserConfig()).toContain('value="new-pass"');
  });

  it('removes credentials and dropped sources together with their disabled entries', async () => {
    writeUserConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    <add key="Gone" value="https://gone.example/v3/index.json" />
  </packageSources>
  <disabledPackageSources>
    <add key="Gone" value="true" />
  </disabledPackageSources>
  <packageSourceCredentials>
    <Gone>
      <add key="Username" value="gone-user" />
      <add key="ClearTextPassword" value="gone-pass" />
    </Gone>
  </packageSourceCredentials>
</configuration>`);

    await editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true },
    ]);

    const text = readUserConfig();
    expect(text).not.toContain('Gone');
    expect(text).not.toContain('gone-user');
    expect(text).not.toContain('gone-pass');
    expect(text).not.toContain('<disabledPackageSources>');
  });

  it('removes credentials for a source when requested', async () => {
    writeUserConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="Private" value="https://private.example/v3/index.json" />
  </packageSources>
  <packageSourceCredentials>
    <Private>
      <add key="Username" value="user" />
      <add key="ClearTextPassword" value="pass" />
    </Private>
  </packageSourceCredentials>
</configuration>`);

    await editor.saveAsync(projectFilePath, userConfigPath(), [
      {
        name: 'Private',
        url: 'https://private.example/v3/index.json',
        enabled: true,
        credentials: { action: 'remove' },
      },
    ]);

    const text = readUserConfig();
    expect(text).not.toContain('<Private>');
    expect(text).not.toContain('value="pass"');
  });

  it('rejects paths that are not part of the discovered configuration files', async () => {
    const outsidePath = path.join(temporaryFolder, 'outside.config');

    await expect(editor.loadAsync(projectFilePath, outsidePath)).rejects.toThrow();
    await expect(editor.saveAsync(projectFilePath, outsidePath, [])).rejects.toThrow();
    await expect(editor.saveAsync(projectFilePath, userConfigPath() + '.bak', [])).rejects.toThrow();
  });

  it('rejects invalid updates', async () => {
    writeUserConfig('<configuration></configuration>');

    await expect(editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true },
      { name: 'NuGet.org', url: 'https://other.example/v3/index.json', enabled: true },
    ])).rejects.toThrow(/already exists/);

    await expect(editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'nuget.org', url: 'https://', enabled: true },
    ])).rejects.toThrow(/not valid/);

    await expect(editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'Renamed', url: 'https://renamed.example/v3/index.json', enabled: true, originalName: 'Missing' },
    ])).rejects.toThrow(/not found/);

    await expect(editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true, credentials: { action: 'replace', username: '', password: 'pass' } },
    ])).rejects.toThrow(/credentials/);

    await expect(editor.saveAsync(projectFilePath, userConfigPath(), 'not-an-array')).rejects.toThrow();
  });

  it('loads and saves NuGet.Config files with a leading UTF-8 BOM', async () => {
    writeUserConfig('\uFEFF<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>\n    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />\n  </packageSources>\n</configuration>\n');

    const loaded = await editor.loadAsync(projectFilePath, userConfigPath());
    expect(loaded.sources).toEqual([
      { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true, hasPassword: false },
    ]);

    await editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true },
    ]);
    expect(readUserConfig().startsWith('\uFEFF')).toBe(true);
  });

  it('reports invalid XML as a parsing error', async () => {
    writeUserConfig('<configuration><packageSources>');

    await expect(editor.loadAsync(projectFilePath, userConfigPath())).rejects.toThrow(/invalid XML/i);
  });

  it('preserves clear and remove directives inside packageSources and disabledPackageSources on save', async () => {
    writeUserConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <remove key="legacy" />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
  <disabledPackageSources>
    <clear />
    <remove key="old-disabled" />
    <add key="nuget.org" value="true" />
  </disabledPackageSources>
</configuration>`);

    await editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: false },
      { name: 'Private', url: 'https://private.example/v3/index.json', enabled: true },
    ]);

    const text = readUserConfig();
    const sourcesSection = /<packageSources>([\s\S]*?)<\/packageSources>/.exec(text)?.[1] ?? '';
    const disabledSection = /<disabledPackageSources>([\s\S]*?)<\/disabledPackageSources>/.exec(text)?.[1] ?? '';

    expect(sourcesSection).toMatch(/<clear\s*\/>/);
    expect(sourcesSection).toContain('<remove key="legacy"');
    expect(sourcesSection.indexOf('<clear')).toBeLessThan(sourcesSection.indexOf('<remove key="legacy"'));
    expect(sourcesSection.indexOf('<remove key="legacy"')).toBeLessThan(sourcesSection.indexOf('key="nuget.org"'));

    expect(disabledSection).toMatch(/<clear\s*\/>/);
    expect(disabledSection).toContain('<remove key="old-disabled"');
    expect(disabledSection.indexOf('<clear')).toBeLessThan(disabledSection.indexOf('<remove key="old-disabled"'));
    expect(disabledSection.indexOf('<remove key="old-disabled"')).toBeLessThan(disabledSection.indexOf('key="nuget.org"'));
  });

  it('preserves disabled entries and credentials for inherited sources not declared in this file', async () => {
    writeUserConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="Local" value="https://local.example/v3/index.json" />
  </packageSources>
  <disabledPackageSources>
    <add key="Inherited" value="true" />
  </disabledPackageSources>
  <packageSourceCredentials>
    <Inherited>
      <add key="Username" value="inherited-user" />
      <add key="ClearTextPassword" value="inherited-pass" />
    </Inherited>
  </packageSourceCredentials>
</configuration>`);

    await editor.saveAsync(projectFilePath, userConfigPath(), [
      { name: 'Local', url: 'https://updated-local.example/v3/index.json', enabled: true },
    ]);

    const text = readUserConfig();
    expect(text).toContain('value="https://updated-local.example/v3/index.json"');
    expect(text).toContain('<disabledPackageSources>');
    expect(text).toContain('<add key="Inherited" value="true"');
    expect(text).toContain('<Inherited>');
    expect(text).toContain('value="inherited-user"');
    expect(text).toContain('value="inherited-pass"');
  });

  it('falls back to copyFile when atomic rename fails and cleans up temp files even if copyFile fails', async () => {
    const configDir = path.dirname(userConfigPath());

    const renameSpy = jest.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('EXDEV rename failed'));
    const copySpy = jest.spyOn(fs.promises, 'copyFile');
    try {
      await editor.saveAsync(projectFilePath, userConfigPath(), [
        { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true },
      ]);

      expect(copySpy).toHaveBeenCalledTimes(1);
      expect(readUserConfig()).toContain('https://api.nuget.org/v3/index.json');
      expect(fs.readdirSync(configDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    } finally {
      renameSpy.mockRestore();
      copySpy.mockRestore();
    }

    const failingRenameSpy = jest.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('EXDEV rename failed'));
    const failingCopySpy = jest.spyOn(fs.promises, 'copyFile').mockRejectedValueOnce(new Error('EACCES copy failed'));
    try {
      await expect(editor.saveAsync(projectFilePath, userConfigPath(), [
        { name: 'Other', url: 'https://other.example/v3/index.json', enabled: true },
      ])).rejects.toThrow('EXDEV rename failed');

      expect(fs.readdirSync(configDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    } finally {
      failingRenameSpy.mockRestore();
      failingCopySpy.mockRestore();
    }
  });
});
