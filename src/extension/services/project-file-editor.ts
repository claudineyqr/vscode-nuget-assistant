import * as fs from 'node:fs';
import * as path from 'node:path';
import { findCentralPackagesFile, isCentralPackageManagementEnabled } from './fs-utils';

interface FileSnapshot {
  path: string;
  content: string | undefined;
}

interface PackageReferenceMatch {
  start: number;
  end: number;
  text: string;
  id: string | undefined;
}

interface EditPlan {
  projectPath: string;
  updatedProject: string;
  centralPath: string | undefined;
  centralContent: string | undefined;
  updatedCentral: string | undefined;
  snapshots: FileSnapshot[];
}

export interface PackageVersionUpdate {
  packageId: string;
  version: string;
}

export class ProjectFileEditor {
  public apply(projectPath: string, packageId: string, version: string | undefined): () => void {
    const plan = this.openEditPlan(projectPath);
    if (version === undefined) {
      const matches = findReferences(plan.updatedProject, 'PackageReference', packageId);
      if (matches.length === 0) {
        throw new Error(`Package ${packageId} is not referenced by ${path.basename(plan.projectPath)}.`);
      }
      plan.updatedProject = removeReferences(plan.updatedProject, matches);
    } else {
      applyVersionUpdate(plan, packageId, version);
    }
    this.writeChanges(plan);
    return () => restoreSnapshots(plan.snapshots);
  }

  public applyMany(projectPath: string, updates: PackageVersionUpdate[]): () => void {
    if (updates.length === 0) {
      return () => undefined;
    }
    const plan = this.openEditPlan(projectPath);
    for (const update of updates) {
      applyVersionUpdate(plan, update.packageId, update.version);
    }
    this.writeChanges(plan);
    return () => restoreSnapshots(plan.snapshots);
  }

  private openEditPlan(projectPath: string): EditPlan {
    const projectContent = fs.readFileSync(projectPath, 'utf8');
    const centralPath = findCentralPackagesFile(path.dirname(projectPath));
    const centralContent = centralPath ? fs.readFileSync(centralPath, 'utf8') : undefined;
    return {
      projectPath,
      updatedProject: projectContent,
      centralPath,
      centralContent,
      updatedCentral: centralContent,
      snapshots: [{ path: projectPath, content: projectContent }],
    };
  }

  private writeChanges(plan: EditPlan): void {
    try {
      fs.writeFileSync(plan.projectPath, plan.updatedProject, 'utf8');
      if (plan.updatedCentral !== undefined && plan.centralPath && plan.updatedCentral !== plan.centralContent) {
        fs.writeFileSync(plan.centralPath, plan.updatedCentral, 'utf8');
      }
    } catch (error) {
      restoreSnapshots(plan.snapshots);
      throw error;
    }
  }
}

function applyVersionUpdate(plan: EditPlan, packageId: string, version: string): void {
  const usesCentralVersions = usesCentralPackageManagement(plan.updatedCentral, packageId);
  const matches = findReferences(plan.updatedProject, 'PackageReference', packageId);
  plan.updatedProject = updateProjectReference(plan.updatedProject, matches, packageId, version, usesCentralVersions);

  if (!usesCentralVersions) {
    return;
  }
  if (!plan.centralPath || plan.updatedCentral === undefined) {
    throw new Error(`Central package management is enabled but Directory.Packages.props was not found for ${plan.projectPath}.`);
  }
  const centralMatches = findReferences(plan.updatedCentral, 'PackageVersion', packageId);
  const renderedVersion = `<PackageVersion Include="${escapeAttribute(packageId)}" Version="${escapeAttribute(version)}" />`;
  plan.updatedCentral = centralMatches.length > 0
    ? updateReferences(plan.updatedCentral, centralMatches, version, false)
    : insertItem(plan.updatedCentral, 'PackageVersion', renderedVersion);

  if (plan.updatedCentral !== plan.centralContent && !plan.snapshots.some((snapshot) => snapshot.path === plan.centralPath)) {
    plan.snapshots.push({ path: plan.centralPath, content: plan.centralContent });
  }
}

function usesCentralPackageManagement(centralContent: string | undefined, packageId: string): boolean {
  if (centralContent === undefined) {
    return false;
  }
  return isCentralPackageManagementEnabled(centralContent) ||
    findReferences(centralContent, 'PackageVersion', packageId).length > 0;
}

function updateProjectReference(
  projectContent: string,
  matches: PackageReferenceMatch[],
  packageId: string,
  version: string,
  usesCentralVersions: boolean
): string {
  if (matches.length > 0) {
    return updateReferences(projectContent, matches, version, usesCentralVersions);
  }
  const rendered = usesCentralVersions
    ? `<PackageReference Include="${escapeAttribute(packageId)}" />`
    : `<PackageReference Include="${escapeAttribute(packageId)}" Version="${escapeAttribute(version)}" />`;
  return insertItem(projectContent, 'PackageReference', rendered);
}

function findReferences(content: string, elementName: string, packageId: string): PackageReferenceMatch[] {
  const escapedName = elementName.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const pattern = new RegExp(String.raw`<${escapedName}\b(?=[^>]*\/)\s*[^>]*\/>|<${escapedName}\b[^>]*>[\s\S]*?<\/${escapedName}\s*>`, 'gi');
  const searchable = content.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, ' '));
  const matches: PackageReferenceMatch[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(searchable)) !== null) {
    const id = /\b(?:Include|Update)\s*=\s*(["'])(.*?)\1/i.exec(match[0])?.[2];
    if (id?.toLowerCase() === packageId.toLowerCase()) {
      matches.push({ start: match.index, end: pattern.lastIndex, text: content.slice(match.index, pattern.lastIndex), id });
    }
  }
  return matches;
}

function removeReferences(content: string, matches: PackageReferenceMatch[]): string {
  for (const match of [...matches].reverse()) {
    let start = match.start;
    let end = match.end;
    const lineStart = content.lastIndexOf('\n', start - 1) + 1;
    const lineEnd = content.indexOf('\n', end);
    const prefix = content.slice(lineStart, start);
    const suffix = content.slice(end, lineEnd < 0 ? content.length : lineEnd);

    if (/^[\t ]*$/.test(prefix) && /^[\t \r]*$/.test(suffix)) {
      start = lineStart;
      end = lineEnd < 0 ? content.length : lineEnd + 1;
    }
    content = content.slice(0, start) + content.slice(end);
  }
  return content;
}

function updateReferences(content: string, matches: PackageReferenceMatch[], version: string, removeVersion: boolean): string {
  for (const match of [...matches].reverse()) {
    let updated = match.text;
    if (removeVersion) {
      updated = updated
        .replace(/\s+Version\s*=\s*(?:"[^"]*"|'[^']*')/i, '')
        .replace(/\s+VersionOverride\s*=\s*(?:"[^"]*"|'[^']*')/i, '')
        .replace(/<Version(?:Override)?\b[^>]*>[\s\S]*?<\/Version(?:Override)?\s*>/gi, '');
    } else {
      const attrPattern = /\bVersion\s*=\s*("[^"]*"|'[^']*')/i;
      if (attrPattern.test(updated)) {
        updated = updated.replace(attrPattern, (_whole, value: string) => `Version=${value[0]}${escapeAttribute(version)}${value[0]}`);
      } else if (/<Version\b/i.test(updated)) {
        updated = updated.replace(/(<Version\b[^>]*>)[\s\S]*?(<\/Version\s*>)/i, `$1${escapeText(version)}$2`);
      } else if (updated.trimEnd().endsWith('/>')) {
        const closingTagIndex = updated.lastIndexOf('/>');
        updated = `${updated.slice(0, closingTagIndex).trimEnd()} Version="${escapeAttribute(version)}" />`;
      } else {
        updated = updated.replace(/^(<[^>]+>)/, `$1<Version>${escapeText(version)}</Version>`);
      }
      updated = updated.replace(/\bVersionOverride\s*=\s*("[^"]*"|'[^']*')/i, (_whole, value: string) => `VersionOverride=${value[0]}${escapeAttribute(version)}${value[0]}`);
      updated = updated.replace(/(<VersionOverride\b[^>]*>)[\s\S]*?(<\/VersionOverride\s*>)/i, `$1${escapeText(version)}$2`);
    }
    content = content.slice(0, match.start) + updated + content.slice(match.end);
  }
  return content;
}

function insertItem(content: string, elementName: string, item: string): string {
  const lineEnding = content.includes('\r\n') ? '\r\n' : '\n';
  const itemGroups = Array.from(content.matchAll(/<ItemGroup\b[^>]*>[\s\S]*?<\/ItemGroup\s*>/gi));
  const itemPattern = new RegExp(String.raw`<${elementName}\b`, 'i');
  const itemGroup = itemGroups.find((group) => {
    const searchable = group[0].replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, ' '));
    return itemPattern.test(searchable);
  }) ?? itemGroups[0];
  if (itemGroup) {
    const closeOffset = itemGroup.index + itemGroup[0].lastIndexOf('</ItemGroup');
    const groupIndent = getIndent(content, itemGroup.index);
    const existingItem = new RegExp(String.raw`<${elementName}\b`, 'i').exec(itemGroup[0]);
    const indent = existingItem ? getIndent(content, itemGroup.index + existingItem.index) : `${groupIndent}  `;
    return insertBeforeClosingTag(content, closeOffset, `${indent}${item}`, groupIndent, lineEnding);
  }

  const projectClose = content.lastIndexOf('</Project>');
  if (projectClose < 0) {
    throw new Error(`Could not find the closing Project element for ${elementName}.`);
  }
  const projectIndent = getIndent(content, projectClose);
  const groupIndent = `${projectIndent}  `;
  const block = `${groupIndent}<ItemGroup>${lineEnding}${groupIndent}  ${item}${lineEnding}${groupIndent}</ItemGroup>`;
  return insertBeforeClosingTag(content, projectClose, block, projectIndent, lineEnding);
}

function insertBeforeClosingTag(
  content: string,
  closeOffset: number,
  block: string,
  closingIndent: string,
  lineEnding: string
): string {
  const lineStart = content.lastIndexOf('\n', closeOffset - 1) + 1;
  const closeLinePrefix = content.slice(lineStart, closeOffset);
  if (/^[\t ]*$/.test(closeLinePrefix)) {
    return `${content.slice(0, lineStart)}${block}${lineEnding}${content.slice(lineStart)}`;
  }
  return `${content.slice(0, closeOffset)}${lineEnding}${block}${lineEnding}${closingIndent}${content.slice(closeOffset)}`;
}

function getIndent(content: string, offset: number): string {
  const lineStart = content.lastIndexOf('\n', offset - 1) + 1;
  return /^[\t ]*/.exec(content.slice(lineStart, offset))?.[0] ?? '';
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

function escapeText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function restoreSnapshots(snapshots: FileSnapshot[]): void {
  for (const snapshot of snapshots) {
    if (snapshot.content !== undefined) {
      fs.writeFileSync(snapshot.path, snapshot.content, 'utf8');
    } else if (fs.existsSync(snapshot.path)) {
      fs.unlinkSync(snapshot.path);
    }
  }
}
