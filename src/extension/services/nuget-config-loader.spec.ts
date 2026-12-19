import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import NuGetConfigLoader from './nuget-config-loader';
import { NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';

describe('NuGetConfigLoader', () => {
  let temporaryFolder: string;
  let appDataFolder: string;
  let projectFolder: string;

  beforeEach(async () => {
    temporaryFolder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nuget-assistant-'));
    appDataFolder = path.join(temporaryFolder, 'AppData', 'Roaming');
    projectFolder = path.join(temporaryFolder, 'repo', 'src');
    await fs.promises.mkdir(projectFolder, { recursive: true });
  });

  afterEach(async () => {
    await fs.promises.rm(temporaryFolder, { recursive: true, force: true });
  });

  it('merges user and ancestor configs and applies clear, remove, and disabled sources', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="user" value="https://user.example/index.json" /><add key="removed" value="https://removed.example/index.json" /></packageSources></configuration>`
    );
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'config', '01.Config'),
      `<configuration><packageSources><add key="additional" value="https://additional.example/index.json" /></packageSources><disabledPackageSources><add key="additional" value="true" /></disabledPackageSources></configuration>`
    );
    await writeConfig(
      path.join(temporaryFolder, 'repo', 'NuGet.Config'),
      `<configuration><packageSources><remove key="removed" /><add key="user" value="https://ancestor.example/index.json" /></packageSources></configuration>`
    );
    await writeConfig(
      path.join(projectFolder, 'NuGet.Config'),
      `<configuration><packageSources><clear /><add key="project" value="https://project.example/index.json" /></packageSources><disabledPackageSources><add key="project" value="true" /></disabledPackageSources></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');

    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([]);
  });

  it('omits disabled sources while keeping enabled sources', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="nuget.org.v2" value="https://disabled.example/v2" /><add key="private" value="https://private.example/v3/index.json" /></packageSources><disabledPackageSources><add key="nuget.org.v2" value="true" /></disabledPackageSources></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');
    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      { name: 'private', url: 'https://private.example/v3/index.json', authorizationHeader: undefined },
    ]);
  });

  it('allows a later config to re-enable a disabled source with false', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="nuget.org.v2" value="https://nuget.example/v2" /></packageSources><disabledPackageSources><add key="nuget.org.v2" value="true" /></disabledPackageSources></configuration>`
    );
    await writeConfig(
      path.join(projectFolder, 'NuGet.Config'),
      `<configuration><disabledPackageSources><add key="nuget.org.v2" value="false" /></disabledPackageSources></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');
    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      { name: 'nuget.org.v2', url: 'https://nuget.example/v2', authorizationHeader: undefined },
    ]);
  });

  it('applies remove and clear to disabled package sources', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="removed" value="https://removed.example" /><add key="still-disabled" value="https://disabled.example" /></packageSources><disabledPackageSources><add key="removed" value="true" /><add key="still-disabled" value="true" /></disabledPackageSources></configuration>`
    );
    await writeConfig(
      path.join(temporaryFolder, 'repo', 'NuGet.Config'),
      `<configuration><disabledPackageSources><remove key="removed" /></disabledPackageSources></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');
    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      { name: 'removed', url: 'https://removed.example', authorizationHeader: undefined },
    ]);

    await writeConfig(
      path.join(projectFolder, 'NuGet.Config'),
      `<configuration><disabledPackageSources><clear /></disabledPackageSources></configuration>`
    );

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      { name: 'removed', url: 'https://removed.example', authorizationHeader: undefined },
      { name: 'still-disabled', url: 'https://disabled.example', authorizationHeader: undefined },
    ]);
  });

  it('finds NuGet.Config case-insensitively', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'nuget.config'),
      `<configuration><packageSources><add key="user" value="https://user.example/index.json" /></packageSources></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');

    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toHaveLength(1);
  });

  it('classifies malformed NuGet.Config XML as a data parsing error', async () => {
    await writeConfig(path.join(appDataFolder, 'NuGet', 'NuGet.Config'), '<configuration><packageSources>');
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');
    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).rejects.toBeInstanceOf(NuGetDataParsingError);
  });

  it('loads the user config from the Unix NuGet folder when APPDATA is unavailable', async () => {
    const homeFolder = path.join(temporaryFolder, 'home');
    await writeConfig(
      path.join(homeFolder, '.nuget', 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="user" value="https://user.example/index.json" /></packageSources></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');

    const loader = new NuGetConfigLoader({ HOME: homeFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      { name: 'user', url: 'https://user.example/index.json', authorizationHeader: undefined },
    ]);
  });

  it('merges additional configs alphabetically and lets ancestor project configs override user URLs and credentials', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="shared" value="https://user.example/v3/index.json" /><add key="user-only" value="https://user-only.example/v3/index.json" /></packageSources><packageSourceCredentials><shared><add key="Username" value="user-u" /><add key="ClearTextPassword" value="user-p" /></shared></packageSourceCredentials></configuration>`
    );
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'config', '01-first.config'),
      `<configuration><packageSources><add key="ordered" value="https://first.example/v3/index.json" /><add key="shared" value="https://first-shared.example/v3/index.json" /></packageSources></configuration>`
    );
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'config', '02-second.config'),
      `<configuration><packageSources><add key="ordered" value="https://second.example/v3/index.json" /></packageSources></configuration>`
    );
    await writeConfig(
      path.join(temporaryFolder, 'repo', 'NuGet.Config'),
      `<configuration><packageSources><add key="shared" value="https://repo.example/v3/index.json" /></packageSources><packageSourceCredentials><shared><add key="Username" value="repo-u" /><add key="ClearTextPassword" value="repo-p" /></shared></packageSourceCredentials></configuration>`
    );
    await writeConfig(
      path.join(projectFolder, 'NuGet.Config'),
      `<configuration><packageSources><add key="shared" value="https://project.example/v3/index.json" /><add key="project-only" value="https://project-only.example/v3/index.json" /></packageSources><packageSourceCredentials><shared><add key="Username" value="project-u" /><add key="ClearTextPassword" value="project-p" /></shared></packageSourceCredentials></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');

    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      {
        name: 'shared',
        url: 'https://project.example/v3/index.json',
        authorizationHeader: `Basic ${Buffer.from('project-u:project-p', 'utf8').toString('base64')}`,
      },
      {
        name: 'user-only',
        url: 'https://user-only.example/v3/index.json',
        authorizationHeader: undefined,
      },
      {
        name: 'ordered',
        url: 'https://second.example/v3/index.json',
        authorizationHeader: undefined,
      },
      {
        name: 'project-only',
        url: 'https://project-only.example/v3/index.json',
        authorizationHeader: undefined,
      },
    ]);
  });

  it('creates a Basic authorization header from clear text credentials', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="private" value="https://private.example/index.json" /></packageSources><packageSourceCredentials><private><add key="Username" value="user" /><add key="ClearTextPassword" value="secret" /></private></packageSourceCredentials></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');

    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      {
        name: 'private',
        url: 'https://private.example/index.json',
        authorizationHeader: 'Basic dXNlcjpzZWNyZXQ=',
      },
    ]);
  });

  it('expands environment variables in usernames and clear text passwords', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="private" value="https://private.example/index.json" /></packageSources><packageSourceCredentials><private><add key="Username" value="%FEED_USERNAME%" /><add key="ClearTextPassword" value="%FEED_PASSWORD%" /></private></packageSourceCredentials></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');
    const loader = new NuGetConfigLoader({
      APPDATA: appDataFolder,
      FEED_USERNAME: 'feed-user',
      FEED_PASSWORD: 'feed-secret',
    });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      {
        name: 'private',
        url: 'https://private.example/index.json',
        authorizationHeader: 'Basic ZmVlZC11c2VyOmZlZWQtc2VjcmV0',
      },
    ]);
  });

  it('keeps missing variables literal and replaces empty variables with an empty value', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="private" value="https://private.example/index.json" /></packageSources><packageSourceCredentials><private><add key="Username" value="%MISSING_USERNAME%" /><add key="ClearTextPassword" value="%EMPTY_PASSWORD%" /></private></packageSourceCredentials></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');
    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder, EMPTY_PASSWORD: '' });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      {
        name: 'private',
        url: 'https://private.example/index.json',
        authorizationHeader: 'Basic JU1JU1NJTkdfVVNFUk5BTUUlOg==',
      },
    ]);
  });

  it('expands environment variables only once', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="private" value="https://private.example/index.json" /></packageSources><packageSourceCredentials><private><add key="Username" value="user" /><add key="ClearTextPassword" value="%FEED_PASSWORD%" /></private></packageSourceCredentials></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');
    const loader = new NuGetConfigLoader({
      APPDATA: appDataFolder,
      FEED_PASSWORD: '%NESTED_PASSWORD%',
      NESTED_PASSWORD: 'should-not-be-expanded',
    });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      {
        name: 'private',
        url: 'https://private.example/index.json',
        authorizationHeader: 'Basic dXNlcjolTkVTVEVEX1BBU1NXT1JEJQ==',
      },
    ]);
  });

  it('skips encrypted Password credentials and logs that they are unsupported', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="private" value="https://private.example/index.json" /></packageSources><packageSourceCredentials><private><add key="Username" value="user" /><add key="Password" value="encrypted-value" /></private></packageSourceCredentials></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');
    const logger = jest.fn();
    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder }, fs.promises, logger);

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      {
        name: 'private',
        url: 'https://private.example/index.json',
        authorizationHeader: undefined,
      },
    ]);
    expect(logger).toHaveBeenCalledWith(
      'Ignoring encrypted Password for source "private"; only ClearTextPassword is supported.'
    );
  });

  it('matches credentials whose source name was XML-encoded by NuGet', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="Private Feed" value="https://private.example/index.json" /></packageSources><packageSourceCredentials><Private_x0020_Feed><add key="Username" value="user" /><add key="ClearTextPassword" value="secret" /></Private_x0020_Feed></packageSourceCredentials></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');

    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      {
        name: 'Private Feed',
        url: 'https://private.example/index.json',
        authorizationHeader: 'Basic dXNlcjpzZWNyZXQ=',
      },
    ]);
  });

  it('ignores package source entries with an empty value attribute', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="empty" value="" /><add key="valid" value="https://valid.example/index.json" /></packageSources></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');

    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      { name: 'valid', url: 'https://valid.example/index.json', authorizationHeader: undefined },
    ]);
  });

  it('matches package source removals and overrides case-insensitively and in document order', async () => {
    await writeConfig(
      path.join(appDataFolder, 'NuGet', 'NuGet.Config'),
      `<configuration><packageSources><add key="Primary" value="https://old.example/index.json" /><add key="Removed" value="https://removed.example/index.json" /></packageSources></configuration>`
    );
    await writeConfig(
      path.join(projectFolder, 'NuGet.Config'),
      `<configuration><packageSources><remove key="removed" /><add key="primary" value="https://new.example/index.json" /><add key="Transient" value="https://transient.example/index.json" /><remove key="transient" /></packageSources></configuration>`
    );
    const projectFilePath = path.join(projectFolder, 'project.csproj');
    await fs.promises.writeFile(projectFilePath, '');

    const loader = new NuGetConfigLoader({ APPDATA: appDataFolder });

    await expect(loader.loadAsync(projectFilePath)).resolves.toEqual([
      { name: 'primary', url: 'https://new.example/index.json', authorizationHeader: undefined },
    ]);
  });

  async function writeConfig(filePath: string, content: string): Promise<void> {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, content);
  }
});
