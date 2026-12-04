import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Element } from '@xmldom/xmldom';
import { InstalledPackage, Project } from '../../shared/models/project';
import { formatErrorMessage } from '../../shared/utils/error-message';
import { NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';
import { walkAncestors } from './fs-utils';
import { localize } from './localization';
import { findDirectChildElement, getDirectChildElements, parseXmlStrict } from './xml-utils';

export default class ProjectFileLoader {
  public async loadProjectAsync(projectFilePath: string): Promise<Project> {
    const projectContent = fs.readFileSync(projectFilePath, 'utf8');
    const packages = this.readPackages(projectContent, path.dirname(projectFilePath));

    return {
      name: path.basename(projectFilePath),
      fsPath: projectFilePath,
      packages,
    };
  }

  private readPackages(projectContent: string, projectFolder: string): InstalledPackage[] {
    const doc = parseProjectXml(projectContent, 'error.invalidProjectXml');
    const itemGroups = doc.documentElement.tagName === 'Project'
      ? getDirectChildElements(doc.documentElement, 'ItemGroup')
      : [];
    const packageReferences = itemGroups.flatMap((group) => getDirectChildElements(group, 'PackageReference'));
    const centralVersions = this.readCentralPackageVersions(projectFolder);

    return packageReferences.flatMap((reference) => {
      const id = reference.getAttribute('Include');
      if (!id) {
        return [];
      }
      const version =
        getAttributeOrChildText(reference, 'VersionOverride') ??
        getAttributeOrChildText(reference, 'Version') ??
        centralVersions.get(id.toLowerCase());

      return version ? [{ id, version }] : [];
    });
  }

  private readCentralPackageVersions(projectFolder: string): Map<string, string> {
    const versions = new Map<string, string>();
    for (const folder of walkAncestors(projectFolder, 'leaf-to-root')) {
      const propsPath = path.join(folder, 'Directory.Packages.props');
      if (!fs.existsSync(propsPath)) {
        continue;
      }
      const doc = parseProjectXml(fs.readFileSync(propsPath, 'utf8'), 'error.invalidCentralPackagesXml');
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
