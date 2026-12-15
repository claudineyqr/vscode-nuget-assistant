import { InstalledPackage, Project, ProjectSet } from '../../shared/models/project';
import { comparePackageVersions } from '../../shared/utils/package-version';
import { Category } from '../models/category';
import { createCatalogEntry } from '../models/package-meta';
import { PackageRowModel } from '../models/package-row-model';

export interface InstalledEntry {
  installedPackage: InstalledPackage;
  projectPaths: string[];
}

export interface PackageIndexSnapshot {
  topLevel: Map<string, InstalledEntry>;
  transitive: Map<string, InstalledEntry>;
}

export function buildPackageIndexSnapshot(projects: Project[], includeTransitive: boolean): PackageIndexSnapshot {
  const topLevel = buildInstalledIndexFromProjects(projects);
  const transitive = includeTransitive ? buildTransitiveIndexFromProjects(projects, topLevel) : new Map<string, InstalledEntry>();
  return { topLevel, transitive };
}

export function createSolutionProjectSummary(projectSet: ProjectSet): Project {
  const snapshot = buildPackageIndexSnapshot(projectSet.projects, true);
  return {
    name: projectSet.name,
    fsPath: projectSet.fsPath,
    packages: Array.from(snapshot.topLevel.values(), (entry) => entry.installedPackage),
    transitivePackages: Array.from(snapshot.transitive.values(), (entry) => entry.installedPackage),
  };
}

export function applyInstalledInformation(packageRowModels: PackageRowModel[], snapshot: PackageIndexSnapshot): void {
  for (const row of packageRowModels) {
    applyRowInstalledInformation(row, snapshot);
  }
}

export function createLocalInstalledRows(query: string, snapshot: PackageIndexSnapshot): PackageRowModel[] {
  const topLevelRows = Array.from(snapshot.topLevel.values(), ({ installedPackage, projectPaths }) =>
    createLocalPackageRow(installedPackage, projectPaths, false)
  );
  const transitiveRows = Array.from(snapshot.transitive.values(), ({ installedPackage }) =>
    createLocalPackageRow(installedPackage, [], true)
  );
  return [...topLevelRows, ...transitiveRows]
    .filter((row) => matchesLocalPackageQuery(row.id, query))
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function mergeInstalledRows(
  sourceResults: PackageRowModel[][],
  query: string,
  snapshot: PackageIndexSnapshot
): PackageRowModel[] {
  const localRows = createLocalInstalledRows('', snapshot);
  const packageRows = localRows.map((localRow) => findMatchingSourceRow(sourceResults, localRow) ?? localRow);
  applyInstalledInformation(packageRows, snapshot);
  return packageRows
    .filter((row) => row.sourceUrl !== '' || matchesLocalPackageQuery(row.id, query))
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function filterPackagesByCategory(
  packageRowModels: PackageRowModel[],
  category: Category,
  showOnlyVulnerable: boolean
): PackageRowModel[] {
  if (category === Category.Updates) {
    return packageRowModels.filter((row) => row.isOutdated);
  }
  if (category === Category.Installed && showOnlyVulnerable) {
    return packageRowModels.filter(hasInstalledVersionVulnerabilities);
  }
  return packageRowModels;
}

export function resolveSelectedProjectPaths(projects: Project[], packageToChange: PackageRowModel | null): string[] {
  if (!packageToChange) {
    return projects.map((project) => project.fsPath);
  }
  if (packageToChange.isInstalled) {
    return packageToChange.installedProjectPaths ?? [];
  }
  return [];
}

export function resolveInstallTargetPaths(
  projects: Project[],
  selectedProjectPaths: string[],
  packageId: string,
  targetVersion: string
): string[] | undefined {
  if (projects.length <= 1) {
    return undefined;
  }
  const normalizedId = packageId.toLowerCase();
  const selectedPaths = new Set(selectedProjectPaths);
  const pathsToChange = projects
    .filter((project) => {
      if (!selectedPaths.has(project.fsPath)) {
        return false;
      }
      const installed = project.packages.find((pkg) => pkg.id.toLowerCase() === normalizedId);
      return installed?.version !== targetVersion;
    })
    .map((project) => project.fsPath);
  return pathsToChange.length > 0 ? pathsToChange : selectedProjectPaths;
}

export function collectIndexedPackageIds(snapshot: PackageIndexSnapshot): string[] {
  return [
    ...Array.from(snapshot.topLevel.values(), (entry) => entry.installedPackage.id),
    ...Array.from(snapshot.transitive.values(), (entry) => entry.installedPackage.id),
  ];
}

export function buildRequiredVersionsMap(snapshot: PackageIndexSnapshot): Record<string, string> {
  return Object.fromEntries(
    [...snapshot.topLevel.entries(), ...snapshot.transitive.entries()].map(([id, entry]) => [
      id,
      entry.installedPackage.version,
    ])
  );
}

function buildInstalledIndexFromProjects(projects: Project[]): Map<string, InstalledEntry> {
  const index = new Map<string, InstalledEntry>();
  for (const project of projects) {
    for (const installedPackage of project.packages) {
      addDirectPackageToIndex(index, project.fsPath, installedPackage);
    }
  }
  return index;
}

function addDirectPackageToIndex(
  index: Map<string, InstalledEntry>,
  projectPath: string,
  installedPackage: InstalledPackage
): void {
  const key = installedPackage.id.toLowerCase();
  const existing = index.get(key);
  if (!existing) {
    index.set(key, { installedPackage, projectPaths: [projectPath] });
    return;
  }
  if (!existing.projectPaths.includes(projectPath)) {
    existing.projectPaths.push(projectPath);
  }
}

function buildTransitiveIndexFromProjects(
  projects: Project[],
  topLevelIndex: Map<string, InstalledEntry>
): Map<string, InstalledEntry> {
  const index = new Map<string, InstalledEntry>();
  for (const project of projects) {
    for (const transitivePackage of project.transitivePackages ?? []) {
      addTransitivePackageToIndex(index, topLevelIndex, project.fsPath, transitivePackage);
    }
  }
  return index;
}

function addTransitivePackageToIndex(
  index: Map<string, InstalledEntry>,
  topLevelIndex: Map<string, InstalledEntry>,
  projectPath: string,
  transitivePackage: InstalledPackage
): void {
  const key = transitivePackage.id.toLowerCase();
  if (topLevelIndex.has(key)) {
    return;
  }
  const existing = index.get(key);
  if (!existing) {
    index.set(key, { installedPackage: transitivePackage, projectPaths: [projectPath] });
    return;
  }
  if (comparePackageVersions(transitivePackage.version, existing.installedPackage.version) > 0) {
    existing.installedPackage = transitivePackage;
  }
  if (!existing.projectPaths.includes(projectPath)) {
    existing.projectPaths.push(projectPath);
  }
}

function applyRowInstalledInformation(row: PackageRowModel, snapshot: PackageIndexSnapshot): void {
  const normalizedId = row.id.toLowerCase();
  const directEntry = snapshot.topLevel.get(normalizedId);
  if (directEntry) {
    row.isInstalled = true;
    row.isTransitive = false;
    row.installedVersion = directEntry.installedPackage.version;
    row.installedVersionMetadata = row.versions?.find((version) => version.version === row.installedVersion);
    row.installedProjectPaths = [...directEntry.projectPaths];
    row.isOutdated = row.installedVersion !== row.version;
    return;
  }

  const transitiveEntry = snapshot.transitive.get(normalizedId);
  if (transitiveEntry) {
    row.isInstalled = false;
    row.isTransitive = true;
    row.installedVersion = transitiveEntry.installedPackage.version;
    row.installedVersionMetadata = row.versions?.find((version) => version.version === row.installedVersion);
    row.installedProjectPaths = [];
    row.isOutdated = false;
    return;
  }

  row.isInstalled = false;
  row.isTransitive = false;
  row.installedVersion = '';
  row.installedVersionMetadata = undefined;
  row.installedProjectPaths = [];
  row.isOutdated = false;
}

function findMatchingSourceRow(sourceResults: PackageRowModel[][], localRow: PackageRowModel): PackageRowModel | undefined {
  const packageId = localRow.id.toLowerCase();
  return sourceResults
    .map((rows) => rows.find((row) => row.id.toLowerCase() === packageId))
    .find((row) => row?.versions?.some((version) => version.version === localRow.installedVersion));
}

function hasInstalledVersionVulnerabilities(row: PackageRowModel): boolean {
  const installedVersion = row.versions?.find((version) => version.version === row.installedVersion);
  return (installedVersion?.vulnerabilities?.length ?? 0) > 0;
}

function createLocalPackageRow(
  installedPackage: InstalledPackage,
  projectPaths: string[],
  isTransitive: boolean
): PackageRowModel {
  const installedVersionMetadata = createCatalogEntry({ id: installedPackage.id, version: installedPackage.version });
  return {
    id: installedPackage.id,
    version: installedPackage.version,
    description: '',
    authors: '',
    iconUrl: '',
    verified: false,
    deprecation: undefined,
    vulnerabilities: undefined,
    installedVersion: installedPackage.version,
    installedVersionMetadata,
    installedProjectPaths: projectPaths,
    isInstalled: !isTransitive,
    isOutdated: false,
    isTransitive,
    sourceUrl: '',
    versions: [installedVersionMetadata],
  };
}

function matchesLocalPackageQuery(packageId: string, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase().replace(/^packageid:\s*/, '').trim();
  return !normalizedQuery || packageId.toLowerCase().includes(normalizedQuery);
}
