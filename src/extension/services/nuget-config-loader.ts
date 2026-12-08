import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Element } from '@xmldom/xmldom';
import { PackageSource } from '../../shared/models/package-source';
import { formatErrorMessage } from '../../shared/utils/error-message';
import { NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';
import { normalizePathForComparison, walkAncestors } from './fs-utils';
import { localize } from './localization';
import {
  findDirectChildElement,
  getDirectChildElements,
  normalizeSourceName,
  parseXmlStrict,
  type ParsedXmlDocument,
} from './xml-utils';

type FileSystem = Pick<typeof fs.promises, 'readFile' | 'readdir'>;

export type NuGetConfigFileKind = 'user' | 'additional' | 'project';

export interface NuGetConfigFileCandidate {
  path: string;
  kind: NuGetConfigFileKind;
  exists: boolean;
}

type SourceCredentials = {
  username?: string;
  clearTextPassword?: string;
};

export default class NuGetConfigLoader {
  public constructor(
    private readonly environment: NodeJS.ProcessEnv = process.env,
    private readonly fileSystem: FileSystem = fs.promises,
    private readonly logger: (message: string) => void = () => undefined
  ) {}

  public async loadAsync(projectFilePath: string): Promise<PackageSource[]> {
    const configPaths = (await this.getConfigFileCandidatesAsync(projectFilePath))
      .filter((candidate) => candidate.exists)
      .map((candidate) => candidate.path);
    this.logger(`Loading NuGet configuration from ${configPaths.length} file(s).`);

    const sources = new Map<string, PackageSource>();
    const disabledSources = new Map<string, boolean>();
    const credentials = new Map<string, SourceCredentials>();

    const documents = await Promise.all(configPaths.map((configPath) => this.readConfigDocumentAsync(configPath)));
    for (const doc of documents) {
      if (doc.documentElement.tagName.toLowerCase() !== 'configuration') {
        continue;
      }
      const root = doc.documentElement;
      this.applyPackageSources(findDirectChildElement(root, 'packageSources'), sources);
      this.applyDisabledPackageSources(findDirectChildElement(root, 'disabledPackageSources'), disabledSources);
      this.applyCredentials(findDirectChildElement(root, 'packageSourceCredentials'), credentials);
    }

    return Array.from(sources.values())
      .filter((source) => !disabledSources.get(normalizeSourceName(source.name)))
      .map((source) => {
        const authorizationHeader = createAuthorizationHeader(credentials.get(normalizeSourceName(source.name)));
        this.logger(`Source "${source.name}" authentication: ${authorizationHeader ? 'configured' : 'not configured'}.`);
        return { ...source, authorizationHeader };
      });
  }

  public async getConfigFileCandidatesAsync(projectFilePath?: string): Promise<NuGetConfigFileCandidate[]> {
    const candidates: NuGetConfigFileCandidate[] = [];
    const userConfigRoot = this.environment['APPDATA'] || this.environment['HOME'] || os.homedir();
    const userNuGetFolder = this.environment['APPDATA']
      ? path.join(userConfigRoot, 'NuGet')
      : path.join(userConfigRoot, '.nuget', 'NuGet');

    const userConfigPath = await this.findFileAsync(userNuGetFolder, 'NuGet.Config');
    candidates.push({
      path: userConfigPath ?? path.join(userNuGetFolder, 'NuGet.Config'),
      kind: 'user',
      exists: userConfigPath !== undefined,
    });

    const additionalConfigs = await this.findConfigFilesAsync(path.join(userNuGetFolder, 'config'));
    for (const configPath of additionalConfigs) {
      candidates.push({ path: configPath, kind: 'additional', exists: true });
    }

    if (projectFilePath) {
      const ancestorFolders = walkAncestors(path.dirname(projectFilePath), 'root-to-leaf');
      const ancestorConfigPaths = await Promise.all(
        ancestorFolders.map((folder) => this.findFileAsync(folder, 'NuGet.Config'))
      );
      for (const configPath of ancestorConfigPaths) {
        if (configPath) {
          candidates.push({ path: configPath, kind: 'project', exists: true });
        }
      }
    }

    const seen = new Set<string>();
    return candidates.filter((candidate) => {
      const key = normalizePathForComparison(candidate.path);
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  private async readConfigDocumentAsync(configPath: string): Promise<ParsedXmlDocument> {
    this.logger(`Reading ${configPath}`);
    const content = await this.fileSystem.readFile(configPath, 'utf8');
    try {
      return parseXmlStrict(content);
    } catch (error) {
      throw new NuGetDataParsingError(localize('error.invalidNugetConfigXml', configPath, formatErrorMessage(error)));
    }
  }

  private async findConfigFilesAsync(folder: string): Promise<string[]> {
    try {
      const entries = await this.fileSystem.readdir(folder, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.config'))
        .map((entry) => path.join(folder, entry.name))
        .sort((left, right) => left.localeCompare(right));
    } catch {
      return [];
    }
  }

  private async findFileAsync(folder: string, fileName: string): Promise<string | undefined> {
    try {
      const entries = await this.fileSystem.readdir(folder, { withFileTypes: true });
      const entry = entries.find((candidate) => candidate.isFile() && candidate.name.toLowerCase() === fileName.toLowerCase());
      return entry ? path.join(folder, entry.name) : undefined;
    } catch {
      return undefined;
    }
  }

  private applyPackageSources(section: Element | undefined, sources: Map<string, PackageSource>): void {
    applyKeyValueSection(
      section,
      sources,
      normalizeSourceName,
      (key, value) => (value ? { name: key, url: value, authorizationHeader: undefined } : undefined)
    );
  }

  private applyDisabledPackageSources(section: Element | undefined, disabledSources: Map<string, boolean>): void {
    applyKeyValueSection(
      section,
      disabledSources,
      normalizeSourceName,
      (_key, rawValue) => {
        const value = rawValue.trim().toLowerCase();
        return value === 'true' || value === 'false' ? value === 'true' : undefined;
      }
    );
  }

  private applyCredentials(section: Element | undefined, credentials: Map<string, SourceCredentials>): void {
    if (!section) {
      return;
    }
    for (const sourceElement of getDirectChildElements(section)) {
      const sourceName = sourceElement.tagName;
      const sourceCredentials: SourceCredentials = {};
      for (const entry of getDirectChildElements(sourceElement, 'add')) {
        const key = entry.getAttribute('key')?.toLowerCase();
        const value = entry.getAttribute('value') ?? undefined;
        if (key === 'username') {
          sourceCredentials.username = this.expandEnvironmentVariables(value);
        } else if (key === 'cleartextpassword') {
          sourceCredentials.clearTextPassword = this.expandEnvironmentVariables(value);
        } else if (key === 'password') {
          this.logger(`Ignoring encrypted Password for source "${sourceName}"; only ClearTextPassword is supported.`);
        }
      }
      credentials.set(normalizeSourceName(sourceName), sourceCredentials);
    }
  }

  private expandEnvironmentVariables(value: string | undefined): string | undefined {
    return value?.replace(/%([^%]+)%/g, (variable, name: string) => this.environment[name] ?? variable);
  }
}

function applyKeyValueSection<T>(
  section: Element | undefined,
  target: Map<string, T>,
  toKey: (rawKey: string) => string,
  toValue: (rawKey: string, rawValue: string) => T | undefined
): void {
  if (!section) {
    return;
  }
  for (const entry of getDirectChildElements(section)) {
    const tagName = entry.tagName.toLowerCase();
    if (tagName === 'clear') {
      target.clear();
    } else if (tagName === 'remove') {
      const key = entry.getAttribute('key');
      if (key) {
        target.delete(toKey(key));
      }
    } else if (tagName === 'add') {
      const key = entry.getAttribute('key');
      const rawValue = entry.getAttribute('value');
      if (!key || rawValue === null) {
        continue;
      }
      const mapped = toValue(key, rawValue);
      if (mapped !== undefined) {
        target.set(toKey(key), mapped);
      }
    }
  }
}

function createAuthorizationHeader(credentials: SourceCredentials | undefined): string | undefined {
  if (!credentials?.username || credentials.clearTextPassword === undefined) {
    return undefined;
  }
  const encoded = Buffer.from(`${credentials.username}:${credentials.clearTextPassword}`, 'utf8').toString('base64');
  return `Basic ${encoded}`;
}
