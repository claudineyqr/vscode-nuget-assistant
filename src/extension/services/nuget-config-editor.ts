import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Document, Element } from '@xmldom/xmldom';
import { NuGetConfigSnapshot, NuGetConfigSource, NuGetConfigSourceUpdate } from '../../shared/models/nuget-config';
import { formatErrorMessage } from '../../shared/utils/error-message';
import { NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';
import { normalizePathForComparison } from './fs-utils';
import { localize } from './localization';
import NuGetConfigLoader, { NuGetConfigFileCandidate } from './nuget-config-loader';
import { ExistingConfigContext, validateNuGetConfigUpdates } from './nuget-config-validator';
import {
  decodeXmlName,
  encodeXmlName,
  findDirectChildElement,
  getDirectChildElements,
  normalizeSourceName,
  parseXmlStrict,
  serializeXml,
  type ParsedXmlDocument,
} from './xml-utils';

const DEFAULT_CONFIG_XML = '<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n</configuration>\n';

export default class NuGetConfigEditor {
  public constructor(private readonly loader: NuGetConfigLoader = new NuGetConfigLoader()) {}

  public async loadAsync(projectFilePath?: string, filePath?: string): Promise<NuGetConfigSnapshot> {
    const candidates = await this.loader.getConfigFileCandidatesAsync(projectFilePath);
    const selected = selectCandidate(candidates, filePath);
    if (!selected) {
      throw new Error(localize('error.nugetConfigFileNotAllowed'));
    }

    const exists = await fileExists(selected.path);
    const sources = exists ? await this.readSourcesAsync(selected.path) : [];
    return {
      files: candidates.map(({ path: candidatePath, kind, exists: candidateExists }) => ({
        path: candidatePath,
        kind,
        exists: candidateExists,
      })),
      selectedFilePath: selected.path,
      fileExists: exists,
      sources,
    };
  }

  public async saveAsync(projectFilePath: string | undefined, filePath: unknown, updates: unknown): Promise<NuGetConfigSnapshot> {
    const candidates = await this.loader.getConfigFileCandidatesAsync(projectFilePath);
    const selected = typeof filePath === 'string' ? selectCandidate(candidates, filePath) : undefined;
    if (!selected) {
      throw new Error(localize('error.nugetConfigFileNotAllowed'));
    }

    const existingText = await readTextAsync(selected.path);
    const baseText = existingText?.trim() ? existingText : DEFAULT_CONFIG_XML;
    const doc = parseConfigDocument(baseText, selected.path);
    const validatedUpdates = validateNuGetConfigUpdates(updates, collectExistingContext(doc.documentElement));

    applyUpdatesToDocument(doc, validatedUpdates);
    await writeTextAtomicAsync(selected.path, serializeXml(doc));
    return this.loadAsync(projectFilePath, selected.path);
  }

  private async readSourcesAsync(filePath: string): Promise<NuGetConfigSource[]> {
    const text = await readTextAsync(filePath);
    if (!text?.trim()) {
      return [];
    }

    const root = parseConfigDocument(text, filePath).documentElement;
    const sources = new Map<string, NuGetConfigSource>();
    for (const entry of getSectionChildren(root, 'packageSources', 'add')) {
      const name = entry.getAttribute('key');
      const url = entry.getAttribute('value');
      if (name && url) {
        sources.set(normalizeSourceName(name), { name, url, enabled: true, hasPassword: false });
      }
    }

    const disabled = new Map<string, boolean>();
    for (const entry of getSectionChildren(root, 'disabledPackageSources', 'add')) {
      const name = entry.getAttribute('key');
      if (name) {
        disabled.set(normalizeSourceName(name), entry.getAttribute('value')?.trim().toLowerCase() === 'true');
      }
    }

    const credentials = new Map<string, { username?: string; password?: string; hasPassword: boolean }>();
    const credentialsSection = findDirectChildElement(root, 'packageSourceCredentials');
    if (credentialsSection) {
      for (const sourceElement of getDirectChildElements(credentialsSection)) {
        const adds = getDirectChildElements(sourceElement, 'add');
        const usernameEntry = adds.find((entry) => entry.getAttribute('key')?.toLowerCase() === 'username');
        const passwordEntry = adds.find((entry) => entry.getAttribute('key')?.toLowerCase() === 'cleartextpassword');
        credentials.set(normalizeSourceName(sourceElement.tagName), {
          username: usernameEntry?.getAttribute('value') ?? undefined,
          password: passwordEntry?.getAttribute('value') ?? undefined,
          hasPassword: passwordEntry !== undefined,
        });
      }
    }

    return Array.from(sources.entries()).map(([key, source]) => {
      const credential = credentials.get(key);
      return {
        ...source,
        enabled: !disabled.get(key),
        username: credential?.username,
        password: credential?.password,
        hasPassword: credential?.hasPassword ?? false,
      };
    });
  }
}

function parseConfigDocument(text: string, filePath: string): ParsedXmlDocument {
  try {
    const doc = parseXmlStrict(text);
    if (doc.documentElement.tagName.toLowerCase() !== 'configuration') {
      throw new Error('Missing <configuration> root element.');
    }
    return doc;
  } catch (error) {
    throw new NuGetDataParsingError(localize('error.invalidNugetConfigXml', filePath, formatErrorMessage(error)));
  }
}

function collectExistingContext(root: Element): ExistingConfigContext {
  const existingSourceNames = new Set(
    getSectionChildren(root, 'packageSources', 'add')
      .map((entry) => entry.getAttribute('key'))
      .filter((name): name is string => Boolean(name))
      .map(normalizeSourceName)
  );

  const existingPasswordSources = new Set<string>();
  const credentialsSection = findDirectChildElement(root, 'packageSourceCredentials');
  if (credentialsSection) {
    for (const sourceElement of getDirectChildElements(credentialsSection)) {
      const hasPassword = getDirectChildElements(sourceElement, 'add')
        .some((entry) => entry.getAttribute('key')?.toLowerCase() === 'cleartextpassword');
      if (hasPassword) {
        existingPasswordSources.add(normalizeSourceName(sourceElement.tagName));
      }
    }
  }

  return { existingSourceNames, existingPasswordSources };
}

function applyUpdatesToDocument(doc: ParsedXmlDocument, updates: NuGetConfigSourceUpdate[]): void {
  const root = doc.documentElement;
  const removedOwnSources = collectRemovedOwnSources(root, updates);

  syncSection(doc, root, 'packageSources', buildPackageSourceElements(doc, root, updates));
  syncSection(doc, root, 'disabledPackageSources', buildDisabledElements(doc, root, updates, removedOwnSources));
  syncSection(doc, root, 'packageSourceCredentials', buildCredentialElements(doc, root, updates, removedOwnSources));
}

function collectRemovedOwnSources(root: Element, updates: NuGetConfigSourceUpdate[]): Set<string> {
  const removed = new Set<string>();
  for (const entry of getSectionChildren(root, 'packageSources', 'add')) {
    const key = entry.getAttribute('key');
    if (key && !findUpdate(updates, key)) {
      removed.add(normalizeSourceName(key));
    }
  }
  return removed;
}

function buildPackageSourceElements(doc: Document, root: Element, updates: NuGetConfigSourceUpdate[]): Element[] {
  const section = findDirectChildElement(root, 'packageSources');
  const preserved = preserveClearAndRemove(section);
  const existingByKey = new Map<string, Element>();
  const unmatched: Element[] = [];

  for (const entry of section ? getDirectChildElements(section, 'add') : []) {
    const key = entry.getAttribute('key');
    const value = entry.getAttribute('value');
    if (!key || value === null) {
      unmatched.push(entry);
      continue;
    }
    const update = findUpdate(updates, key);
    if (!update) {
      continue;
    }
    const updateKey = normalizeSourceName(update.name);
    if (!existingByKey.has(updateKey)) {
      entry.setAttribute('key', update.name);
      entry.setAttribute('value', update.url);
      existingByKey.set(updateKey, entry);
    }
  }

  const orderedAdds = updates.map((update) => {
    const key = normalizeSourceName(update.name);
    const existing = existingByKey.get(key);
    if (existing) {
      existingByKey.delete(key);
      return existing;
    }
    return createAddElement(doc, update.name, update.url);
  });

  return [...preserved, ...orderedAdds, ...unmatched];
}

function buildDisabledElements(
  doc: Document,
  root: Element,
  updates: NuGetConfigSourceUpdate[],
  removedOwnSources: Set<string>
): Element[] {
  const section = findDirectChildElement(root, 'disabledPackageSources');
  const preserved = preserveClearAndRemove(section);
  const consumed = new Set<string>();
  const adds: Element[] = [];

  for (const entry of section ? getDirectChildElements(section, 'add') : []) {
    const key = entry.getAttribute('key');
    if (!key) {
      adds.push(entry);
      continue;
    }
    if (removedOwnSources.has(normalizeSourceName(key))) {
      continue;
    }
    const update = findUpdate(updates, key);
    if (!update) {
      adds.push(entry);
      continue;
    }
    const updateKey = normalizeSourceName(update.name);
    if (consumed.has(updateKey)) {
      continue;
    }
    consumed.add(updateKey);
    if (!update.enabled) {
      entry.setAttribute('key', update.name);
      entry.setAttribute('value', 'true');
      adds.push(entry);
    }
  }

  for (const update of updates) {
    const updateKey = normalizeSourceName(update.name);
    if (!update.enabled && !consumed.has(updateKey)) {
      consumed.add(updateKey);
      adds.push(createAddElement(doc, update.name, 'true'));
    }
  }

  return [...preserved, ...adds];
}

function buildCredentialElements(
  doc: Document,
  root: Element,
  updates: NuGetConfigSourceUpdate[],
  removedOwnSources: Set<string>
): Element[] {
  const section = findDirectChildElement(root, 'packageSourceCredentials');
  const entries: Array<{ encodedName: string; element: Element }> = [];
  const handled = new Set<string>();

  for (const sourceElement of section ? getDirectChildElements(section) : []) {
    const decodedName = decodeXmlName(sourceElement.tagName);
    const existingAdds = getDirectChildElements(sourceElement, 'add');
    const update = findUpdate(updates, decodedName);

    if (!update) {
      if (!removedOwnSources.has(normalizeSourceName(decodedName)) && existingAdds.length > 0) {
        entries.push({ encodedName: sourceElement.tagName, element: buildCredentialNode(doc, sourceElement.tagName, existingAdds) });
      }
      continue;
    }

    const updateKey = normalizeSourceName(update.name);
    if (handled.has(updateKey)) {
      continue;
    }
    handled.add(updateKey);

    const action = update.credentials?.action ?? 'keep';
    if (action === 'remove') {
      continue;
    }

    const targetEncodedName =
      action === 'replace' || update.name !== decodedName ? encodeXmlName(update.name) : sourceElement.tagName;
    const nextAdds = action === 'replace'
      ? applyCredentialUpdate(doc, existingAdds, update.credentials?.username ?? '', update.credentials?.password)
      : existingAdds;
    if (nextAdds.length > 0) {
      entries.push({ encodedName: targetEncodedName, element: buildCredentialNode(doc, targetEncodedName, nextAdds) });
    }
  }

  for (const update of updates) {
    const updateKey = normalizeSourceName(update.name);
    if (handled.has(updateKey) || update.credentials?.action !== 'replace') {
      continue;
    }
    handled.add(updateKey);
    const encodedName = encodeXmlName(update.name);
    const adds = applyCredentialUpdate(doc, [], update.credentials.username ?? '', update.credentials.password);
    entries.push({ encodedName, element: buildCredentialNode(doc, encodedName, adds) });
  }

  const order = new Map<string, number>();
  updates.forEach((update, index) => {
    order.set(normalizeSourceName(update.name), index);
    if (update.originalName) {
      order.set(normalizeSourceName(update.originalName), index);
    }
  });
  const orderOf = (encodedName: string): number => order.get(normalizeSourceName(encodedName)) ?? Number.MAX_SAFE_INTEGER;
  entries.sort((left, right) => orderOf(left.encodedName) - orderOf(right.encodedName));

  return entries.map((entry) => entry.element);
}

function applyCredentialUpdate(doc: Document, existingAdds: Element[], username: string, password: string | undefined): Element[] {
  const result = [...existingAdds];
  upsertCredentialEntry(doc, result, 'Username', username);
  if (password !== undefined) {
    upsertCredentialEntry(doc, result, 'ClearTextPassword', password);
  }
  return result;
}

function upsertCredentialEntry(doc: Document, entries: Element[], key: string, value: string): void {
  const existing = entries.find((entry) => entry.getAttribute('key')?.toLowerCase() === key.toLowerCase());
  if (existing) {
    existing.setAttribute('value', value);
  } else {
    entries.push(createAddElement(doc, key, value));
  }
}

function buildCredentialNode(doc: Document, encodedName: string, addElements: Element[]): Element {
  const container = doc.createElement(encodedName);
  setFormattedChildren(doc, container, addElements, '    ');
  return container;
}

function syncSection(doc: Document, root: Element, sectionName: string, children: Element[]): void {
  const existing = findDirectChildElement(root, sectionName);
  if (children.length === 0) {
    if (existing) {
      removeElementWithIndent(root, existing);
    }
    return;
  }

  const target = existing ?? appendSectionElement(doc, root, sectionName);
  setFormattedChildren(doc, target, children, '  ');
}

function appendSectionElement(doc: Document, root: Element, sectionName: string): Element {
  const section = doc.createElement(sectionName);
  const lastChild = root.lastChild;
  if (lastChild && lastChild.nodeType === 3 && /^\s*$/.test(lastChild.nodeValue ?? '')) {
    root.insertBefore(doc.createTextNode('\n  '), lastChild);
    root.insertBefore(section, lastChild);
  } else {
    root.appendChild(doc.createTextNode('\n  '));
    root.appendChild(section);
    root.appendChild(doc.createTextNode('\n'));
  }
  return section;
}

function removeElementWithIndent(parent: Element, element: Element): void {
  const previous = element.previousSibling;
  if (previous && previous.nodeType === 3 && /^[ \t\r\n]*$/.test(previous.nodeValue ?? '')) {
    parent.removeChild(previous);
  }
  parent.removeChild(element);
}

function setFormattedChildren(doc: Document, container: Element, children: Element[], baseIndent: string): void {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
  for (const child of children) {
    container.appendChild(doc.createTextNode(`\n${baseIndent}  `));
    container.appendChild(child);
  }
  container.appendChild(doc.createTextNode(`\n${baseIndent}`));
}

function preserveClearAndRemove(section: Element | undefined): Element[] {
  if (!section) {
    return [];
  }
  const clear = findDirectChildElement(section, 'clear');
  const removes = getDirectChildElements(section, 'remove');
  return [...(clear ? [clear] : []), ...removes];
}

function createAddElement(doc: Document, key: string, value: string): Element {
  const element = doc.createElement('add');
  element.setAttribute('key', key);
  element.setAttribute('value', value);
  return element;
}

function getSectionChildren(root: Element, sectionName: string, childName: string): Element[] {
  const section = findDirectChildElement(root, sectionName);
  return section ? getDirectChildElements(section, childName) : [];
}

function findUpdate(updates: NuGetConfigSourceUpdate[], sourceName: string): NuGetConfigSourceUpdate | undefined {
  const normalized = normalizeSourceName(sourceName);
  return updates.find((update) =>
    normalizeSourceName(update.originalName ?? update.name) === normalized ||
    normalizeSourceName(update.name) === normalized
  );
}

function selectCandidate(
  candidates: NuGetConfigFileCandidate[],
  filePath: string | undefined
): NuGetConfigFileCandidate | undefined {
  if (!filePath) {
    return candidates[0];
  }
  const normalized = normalizePathForComparison(filePath);
  return candidates.find((candidate) => normalizePathForComparison(candidate.path) === normalized);
}

async function readTextAsync(filePath: string): Promise<string | undefined> {
  try {
    return await fs.promises.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

async function writeTextAtomicAsync(filePath: string, text: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(temporaryPath, text, 'utf8');
  try {
    await fs.promises.rename(temporaryPath, filePath);
  } catch (error) {
    try {
      await fs.promises.copyFile(temporaryPath, filePath);
      await fs.promises.rm(temporaryPath, { force: true });
    } catch {
      await fs.promises.rm(temporaryPath, { force: true });
      throw error;
    }
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.promises.access(filePath, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
