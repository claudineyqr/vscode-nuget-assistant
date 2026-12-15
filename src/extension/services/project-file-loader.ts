import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Element } from '@xmldom/xmldom';
import { InstalledPackage, Project } from '../../shared/models/project';
import { formatErrorMessage } from '../../shared/utils/error-message';
import { NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';
import { comparePackageVersions } from '../../shared/utils/package-version';
import { walkAncestors } from './fs-utils';
import { localize } from './localization';
import { isRecord } from './security-validation';
import { findDirectChildElement, getDirectChildElements, parseXmlStrict } from './xml-utils';

export default class ProjectFileLoader {
  public async loadProjectAsync(projectFilePath: string): Promise<Project> {
    const projectContent = await fs.promises.readFile(projectFilePath, 'utf8');
    const projectFolder = path.dirname(projectFilePath);
    const doc = parseProjectXml(projectContent, 'error.invalidProjectXml');
    const root = doc.documentElement;
    const { packages, topLevelIds } = await this.readPackagesAsync(root, projectFolder);
    const transitivePackages = await this.readTransitivePackagesAsync(root, projectFolder, topLevelIds);

    return {
      name: path.basename(projectFilePath),
      fsPath: projectFilePath,
      packages,
      transitivePackages,
    };
  }

  private async readPackagesAsync(
    root: Element,
    projectFolder: string
  ): Promise<{ packages: InstalledPackage[]; topLevelIds: Set<string> }> {
    const itemGroups = root.tagName === 'Project'
      ? getDirectChildElements(root, 'ItemGroup')
      : [];
    const packageReferences = itemGroups.flatMap((group) => getDirectChildElements(group, 'PackageReference'));
    const centralVersions = await this.readCentralPackageVersionsAsync(projectFolder);
    const topLevelIds = new Set<string>();

    const packages = packageReferences.flatMap((reference) => {
      const id = reference.getAttribute('Include');
      if (!id) {
        return [];
      }
      topLevelIds.add(id.toLowerCase());
      const version =
        getAttributeOrChildText(reference, 'VersionOverride') ??
        getAttributeOrChildText(reference, 'Version') ??
        centralVersions.get(id.toLowerCase());

      return version ? [{ id, version }] : [];
    });

    return { packages, topLevelIds };
  }

  private async readTransitivePackagesAsync(
    root: Element,
    projectFolder: string,
    topLevelIds: Set<string>
  ): Promise<InstalledPackage[]> {
    const assetsPath = resolveProjectAssetsPath(root, projectFolder);
    const assets = assetsPath ? await readAssetsJsonAsync(assetsPath) : undefined;
    if (!assets || !isRecord(assets['targets'])) {
      return [];
    }

    const excludedIds = new Set([...topLevelIds, ...collectAutoReferencedIds(assets)]);
    const targets = assets['targets'];
    const allTargetKeys = Object.keys(targets);
    const frameworkTargetKeys = allTargetKeys.filter((targetKey) => !targetKey.includes('/'));
    const selectedTargetKeys = frameworkTargetKeys.length > 0 ? frameworkTargetKeys : allTargetKeys;
    const transitiveById = new Map<string, InstalledPackage>();

    for (const targetKey of selectedTargetKeys) {
      collectTargetPackages(targets[targetKey], excludedIds, transitiveById);
    }

    return Array.from(transitiveById.values()).sort((left, right) => left.id.localeCompare(right.id));
  }

  private async readCentralPackageVersionsAsync(projectFolder: string): Promise<Map<string, string>> {
    const propsPaths = walkAncestors(projectFolder, 'leaf-to-root')
      .map((folder) => path.join(folder, 'Directory.Packages.props'))
      .filter((propsPath) => fs.existsSync(propsPath));
    const propsContents = await Promise.all(propsPaths.map((propsPath) => fs.promises.readFile(propsPath, 'utf8')));

    const versions = new Map<string, string>();
    for (const propsContent of propsContents) {
      const doc = parseProjectXml(propsContent, 'error.invalidCentralPackagesXml');
      const itemGroups = doc.documentElement.tagName === 'Project'
        ? getDirectChildElements(doc.documentElement, 'ItemGroup')
        : [];
      for (const packageVersion of itemGroups.flatMap((group) => getDirectChildElements(group, 'PackageVersion'))) {
        const id = packageVersion.getAttribute('Include');
        const version = getAttributeOrChildText(packageVersion, 'Version');
        if (id && version && !versions.has(id.toLowerCase())) {
          versions.set(id.toLowerCase(), version);
        }
      }
    }
    return versions;
  }
}

function parseProjectXml(content: string, errorKey: 'error.invalidProjectXml' | 'error.invalidCentralPackagesXml') {
  try {
    return parseXmlStrict(content);
  } catch (error) {
    throw new NuGetDataParsingError(localize(errorKey, formatErrorMessage(error)));
  }
}

function getAttributeOrChildText(element: Element, name: string): string | undefined {
  const attribute = element.getAttribute(name);
  if (attribute) {
    return attribute;
  }
  const child = findDirectChildElement(element, name);
  const text = child?.textContent ?? undefined;
  return text || undefined;
}

function resolveProjectAssetsPath(root: Element, projectFolder: string): string | undefined {
  const candidates: string[] = [];
  if (root.tagName === 'Project') {
    const propertyGroups = getDirectChildElements(root, 'PropertyGroup');
    for (const propertyName of ['MSBuildProjectExtensionsPath', 'BaseIntermediateOutputPath']) {
      for (const group of propertyGroups) {
        const value = findDirectChildElement(group, propertyName)?.textContent?.trim();
        if (value && !value.includes('$(')) {
          const normalized = value.replace(/[\\/]/g, path.sep);
          candidates.push(path.resolve(projectFolder, normalized, 'project.assets.json'));
        }
      }
    }
  }
  candidates.push(path.join(projectFolder, 'obj', 'project.assets.json'));
  return candidates.find((candidate) => fs.existsSync(candidate));
}

async function readAssetsJsonAsync(assetsPath: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await fs.promises.readFile(assetsPath, 'utf8'));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function collectTargetPackages(
  targetLibraries: unknown,
  excludedIds: Set<string>,
  transitiveById: Map<string, InstalledPackage>
): void {
  if (!isRecord(targetLibraries)) {
    return;
  }
  for (const [libraryKey, libraryValue] of Object.entries(targetLibraries)) {
    const candidate = parseTargetPackage(libraryKey, libraryValue);
    if (!candidate) {
      continue;
    }
    const normalizedId = candidate.id.toLowerCase();
    if (excludedIds.has(normalizedId)) {
      continue;
    }
    const existing = transitiveById.get(normalizedId);
    if (!existing || comparePackageVersions(candidate.version, existing.version) > 0) {
      transitiveById.set(normalizedId, candidate);
    }
  }
}

function parseTargetPackage(libraryKey: string, libraryValue: unknown): InstalledPackage | undefined {
  if (!isRecord(libraryValue) || libraryValue['type'] !== 'package') {
    return undefined;
  }
  const separatorIndex = libraryKey.indexOf('/');
  if (separatorIndex <= 0 || separatorIndex === libraryKey.length - 1) {
    return undefined;
  }
  return {
    id: libraryKey.slice(0, separatorIndex),
    version: libraryKey.slice(separatorIndex + 1),
  };
}

function collectAutoReferencedIds(assets: Record<string, unknown>): Set<string> {
  const autoReferencedIds = new Set<string>();
  const projectSection = assets['project'];
  if (!isRecord(projectSection) || !isRecord(projectSection['frameworks'])) {
    return autoReferencedIds;
  }
  for (const framework of Object.values(projectSection['frameworks'])) {
    if (!isRecord(framework) || !isRecord(framework['dependencies'])) {
      continue;
    }
    for (const [packageId, dependency] of Object.entries(framework['dependencies'])) {
      if (isRecord(dependency) && dependency['autoReferenced'] === true) {
        autoReferencedIds.add(packageId.toLowerCase());
      }
    }
  }
  return autoReferencedIds;
}
