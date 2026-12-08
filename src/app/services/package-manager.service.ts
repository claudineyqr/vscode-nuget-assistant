import { Injectable } from '@angular/core';
import { BehaviorSubject, catchError, forkJoin, map, Observable, of, Subject, Subscription, switchMap } from 'rxjs';
import { PackageOperationStatus } from '../../shared/models/extension-message';
import { PackageSource } from '../../shared/models/package-source';
import { InstalledPackage, Project, ProjectSet } from '../../shared/models/project';
import {
  InstallMessage,
  InstallPackagesMessage,
  OpenNuGetConfigPageMessage,
  UninstallMessage,
} from '../../shared/models/ui-message';
import { Category } from '../models/category';
import { ALL_PACKAGE_SOURCES, NUGET_ORG } from '../models/constants';
import { createCatalogEntry } from '../models/package-meta';
import { PackageRowModel } from '../models/package-row-model';
import { NuGetApiService } from './nuget-api.service';
import { VscodeService } from './vscode.service';

interface InstalledEntry {
  installedPackage: InstalledPackage;
  projectPaths: string[];
}

@Injectable({
  providedIn: 'root',
})
export class PackageManagerService {
  private readonly _packageSearchRequested = new Subject<string>();
  public readonly packageSearchRequested = this._packageSearchRequested.asObservable();

  private readonly _currentSources = new BehaviorSubject<PackageSource[]>([]);
  public readonly currentSources = this._currentSources.asObservable();

  private readonly _currentCategory = new BehaviorSubject<Category>(Category.Browse);
  public readonly currentCategory = this._currentCategory.asObservable();

  private readonly _currentProject = new BehaviorSubject<Project | null>(null);
  public readonly currentProject = this._currentProject.asObservable();

  private readonly _currentProjects = new BehaviorSubject<Project[]>([]);
  public readonly currentProjects = this._currentProjects.asObservable();

  private readonly _isSolutionMode = new BehaviorSubject<boolean>(false);
  public readonly isSolutionMode = this._isSolutionMode.asObservable();

  private readonly _selectedProjectPaths = new BehaviorSubject<string[]>([]);
  public readonly selectedProjectPaths = this._selectedProjectPaths.asObservable();

  private readonly _currentPackages = new BehaviorSubject<PackageRowModel[] | null>(null);
  public readonly currentPackages = this._currentPackages.asObservable();

  private readonly _currentSelectedPackage = new BehaviorSubject<PackageRowModel | null>(null);
  public readonly currentSelectedPackage = this._currentSelectedPackage.asObservable();

  private readonly _currentSelectedPackageId = new BehaviorSubject<string | null>(null);
  public readonly currentSelectedPackageId = this._currentSelectedPackageId.asObservable();

  private readonly _currentSelectedPackageSourceUrl = new BehaviorSubject<string | null>(null);
  public readonly currentSelectedPackageSourceUrl = this._currentSelectedPackageSourceUrl.asObservable();

  private readonly _currentPackageOperation = new BehaviorSubject<PackageOperationStatus | null>(null);
  public readonly currentPackageOperation = this._currentPackageOperation.asObservable();

  private _preferredSourceUrl: string | undefined;
  private showOnlyVulnerable = false;
  private _currentSource: PackageSource | undefined;
  private _currentQuery = '';
  private _currentPrerelease = false;
  private activeSearchSubscription: Subscription | undefined;
  private activeSelectedPackageSubscription: Subscription | undefined;

  public get preferredSourceUrl(): string | undefined {
    return this._preferredSourceUrl;
  }

  constructor(private readonly nugetService: NuGetApiService, private readonly vscodeService: VscodeService) {
    vscodeService.postMessage({ command: 'load-project' });
  }

  public requestPackageSearch(packageId: string): void {
    this.changeCurrentCategory(Category.Browse);
    this._packageSearchRequested.next(`packageid:${packageId}`);
  }

  public queryForPackages(query: string, prerelease: boolean, source: PackageSource, preserveCurrentPackages = false): void {
    this.cancelOngoingRequests();
    this._currentSelectedPackage.next(null);
    this._currentSelectedPackageId.next(null);
    this._currentSelectedPackageSourceUrl.next(null);
    if (!preserveCurrentPackages) {
      this._currentPackages.next(null);
    }

    this._currentSource = source;
    this._currentQuery = query;
    this._currentPrerelease = prerelease;

    const currentCategory = this._currentCategory.value;
    const isAllSources = source === ALL_PACKAGE_SOURCES;
    const sources = this._currentSources.value.length > 0 ? this._currentSources.value : [isAllSources ? NUGET_ORG : source];

    if (currentCategory === Category.Browse) {
      const search$ = isAllSources
        ? this.nugetService.searchAll(query, prerelease, sources)
        : this.nugetService.search(query, prerelease, source);
      this.runSearch(
        search$.pipe(
          map((rows) => {
            this.setInstalledInformation(rows);
            return rows;
          }),
          switchMap((rows) => this.loadInstalledVersionMetadata(rows, sources))
        ),
        (rows) => this._currentPackages.next(rows),
        () => this._currentPackages.next([])
      );
      return;
    }

    const installedIndex = this.buildInstalledIndex();
    const installedPackageIds = Array.from(installedIndex.values()).map((entry) => entry.installedPackage.id);
    if (!installedPackageIds.length) {
      this._currentPackages.next([]);
      return;
    }

    const requiredVersions = Object.fromEntries(
      Array.from(installedIndex.entries()).map(([id, entry]) => [id, entry.installedPackage.version])
    );

    if (currentCategory === Category.Installed) {
      const sourceSearches = sources.map((packageSource) =>
        this.nugetService.searchByPackageIds(installedPackageIds, query, prerelease, packageSource, requiredVersions).pipe(
          catchError(() => of([] as PackageRowModel[]))
        )
      );
      this.runSearch(
        forkJoin(sourceSearches),
        (sourceResults) => this._currentPackages.next(this.filterResultsToMatchCategory(this.mergeInstalledPackageRows(sourceResults, query))),
        () => this._currentPackages.next(this.filterResultsToMatchCategory(this.createLocalInstalledPackageRows(query)))
      );
      return;
    }

    const otherSearch$ = isAllSources
      ? this.nugetService.searchByPackageIdsAll(installedPackageIds, query, prerelease, sources, requiredVersions)
      : this.nugetService.searchByPackageIds(installedPackageIds, query, prerelease, source, requiredVersions);
    this.runSearch(
      otherSearch$,
      (rows) => {
        this.setInstalledInformation(rows);
        this._currentPackages.next(this.filterResultsToMatchCategory(rows));
      },
      () => this._currentPackages.next([])
    );
  }

  public refreshCurrentPackages(preserveCurrentPackages = false): void {
    if (this._currentSource) {
      this.queryForPackages(this._currentQuery, this._currentPrerelease, this._currentSource, preserveCurrentPackages);
    }
  }

  public changeCurrentProject(project: Project): void {
    this._isSolutionMode.next(false);
    this._currentProject.next(project);
    this._currentProjects.next([project]);
    this._selectedProjectPaths.next([project.fsPath]);

    const currentPackages = this._currentPackages.value;
    if (currentPackages && project.packages.length) {
      this.setInstalledInformation(currentPackages);
    }
  }

  public changeCurrentProjectSet(projectSet: ProjectSet): void {
    this._isSolutionMode.next(true);
    const availablePaths = new Set(projectSet.projects.map((project) => project.fsPath));
    const selectedPaths = this._selectedProjectPaths.value.filter((projectPath) => availablePaths.has(projectPath));
    const uniquePackages = Array.from(buildInstalledIndexFromProjects(projectSet.projects).values()).map((entry) => entry.installedPackage);

    this._currentProjects.next(projectSet.projects);
    this._currentProject.next({ name: projectSet.name, fsPath: projectSet.fsPath, packages: uniquePackages });
    this._selectedProjectPaths.next(selectedPaths);

    const currentPackages = this._currentPackages.value;
    if (currentPackages) {
      this.setInstalledInformation(currentPackages);
    }
  }

  public prepareProjectSelection(packageToChange: PackageRowModel | null): void {
    const projectPaths = !packageToChange
      ? this._currentProjects.value.map((project) => project.fsPath)
      : packageToChange.isInstalled
        ? (packageToChange.installedProjectPaths ?? [])
        : [];
    this._selectedProjectPaths.next(projectPaths);
  }

  public setSelectedProjectPaths(projectPaths: string[]): void {
    this._selectedProjectPaths.next(projectPaths);
  }

  public changeCurrentSources(sources: PackageSource[], selectedSourceUrl?: string): void {
    this._preferredSourceUrl = selectedSourceUrl;
    this._currentSources.next(sources);
  }

  public changeCurrentSelectedPackage(selectedPackage: PackageRowModel | null): void {
    this.activeSelectedPackageSubscription?.unsubscribe();
    this.activeSelectedPackageSubscription = undefined;
    this._currentSelectedPackageId.next(selectedPackage?.id ?? null);
    this._currentSelectedPackageSourceUrl.next(selectedPackage?.sourceUrl ?? null);
    this._currentSelectedPackage.next(null);

    if (selectedPackage == null || selectedPackage.versions !== undefined) {
      this._currentSelectedPackage.next(selectedPackage);
      return;
    }
    if (!this._currentSource) {
      return;
    }

    const source = this._currentSource === ALL_PACKAGE_SOURCES
      ? this._currentSources.value.find((candidate) => candidate.url === selectedPackage.sourceUrl)
      : this._currentSource;
    if (!source) {
      return;
    }

    const requiredVersions = selectedPackage.isInstalled ? { [selectedPackage.id.toLowerCase()]: selectedPackage.installedVersion } : undefined;
    const detailsRequest = requiredVersions
      ? this.nugetService.searchByPackageIds([selectedPackage.id], '', this._currentPrerelease, source, requiredVersions)
      : this.nugetService.searchByPackageIds([selectedPackage.id], '', this._currentPrerelease, source);

    this.activeSelectedPackageSubscription = detailsRequest.subscribe({
      next: (results) => {
        if (!this.isStillSelected(selectedPackage)) {
          return;
        }
        selectedPackage.versions = results[0]?.versions ?? [];
        this._currentSelectedPackage.next(selectedPackage);
      },
      error: () => {
        if (this.isStillSelected(selectedPackage)) {
          this._currentSelectedPackageId.next(null);
          this._currentSelectedPackageSourceUrl.next(null);
        }
      },
    });
  }

  public cancelOngoingRequests(): void {
    this.activeSearchSubscription?.unsubscribe();
    this.activeSearchSubscription = undefined;
    this.activeSelectedPackageSubscription?.unsubscribe();
    this.activeSelectedPackageSubscription = undefined;
  }

  public changeCurrentCategory(category: Category): void {
    this._currentCategory.next(category);
  }

  public changeShowOnlyVulnerable(showOnlyVulnerable: boolean): void {
    this.showOnlyVulnerable = showOnlyVulnerable;
  }

  public installPackage(packageToInstall: PackageRowModel | null, version?: string, operation?: 'install' | 'update'): void {
    if (packageToInstall === null) {
      return;
    }
    const targetVersion = version ?? packageToInstall.version;
    const targetProjectPaths = this.getTargetProjectPathsForInstall(packageToInstall.id, targetVersion);
    this.vscodeService.postMessage(this.mapPackageToInstallMessage(packageToInstall, version, targetProjectPaths, operation));
  }

  public installPackages(packagesToInstall: PackageRowModel[]): void {
    if (packagesToInstall.length <= 0) {
      return;
    }
    const packages = packagesToInstall.map((item) =>
      this.mapPackageToInstallMessage(item, undefined, item.installedProjectPaths ?? [], item.isOutdated ? 'update' : 'install')
    );
    this.vscodeService.postMessage({ command: 'add-packages', packages } as InstallPackagesMessage);
  }

  public uninstallPackage(packageToUninstall: PackageRowModel | null): void {
    if (packageToUninstall === null) {
      return;
    }
    this.prepareProjectSelection(packageToUninstall);
    this.vscodeService.postMessage({
      command: 'remove-package',
      projectName: this._currentProject.value?.fsPath,
      packageId: packageToUninstall.id,
      projectPaths: this.getProjectPathsForMessage(this._selectedProjectPaths.value),
    } as UninstallMessage);
  }

  public changeCurrentPackageOperation(operation: PackageOperationStatus | null): void {
    this._currentPackageOperation.next(operation);
  }

  public cancelCurrentPackageOperation(): void {
    this.vscodeService.postMessage({ command: 'cancel-package-operation' });
  }

  public openNuGetConfig(): void {
    this.vscodeService.postMessage({ command: 'open-nuget-config-page' } as OpenNuGetConfigPageMessage);
  }

  private runSearch<T>(source$: Observable<T>, onNext: (value: T) => void, onError: () => void): void {
    this.activeSearchSubscription = source$.subscribe({ next: onNext, error: onError });
  }

  private isStillSelected(candidate: PackageRowModel): boolean {
    return (
      this._currentSelectedPackageId.value === candidate.id &&
      this._currentSelectedPackageSourceUrl.value === candidate.sourceUrl
    );
  }

  private mapPackageToInstallMessage(
    packageToInstall: PackageRowModel,
    version?: string,
    projectPaths?: string[],
    operation?: 'install' | 'update'
  ): InstallMessage {
    const currentProject = this._currentProject.value;
    if (!currentProject) {
      throw new Error('Current project cannot be undefined');
    }
    return {
      command: 'add-package',
      projectName: currentProject.fsPath,
      packageId: packageToInstall.id,
      packageVersion: version ?? packageToInstall.version,
      packageSourceUrl: packageToInstall.sourceUrl,
      projectPaths: projectPaths ?? this.getProjectPathsForMessage(this._selectedProjectPaths.value),
      operation: operation ?? (packageToInstall.isOutdated ? 'update' : 'install'),
    };
  }

  private setInstalledInformation(packageRowModels: PackageRowModel[]): void {
    if (!this._currentProjects.value.length) {
      return;
    }
    const installedIndex = this.buildInstalledIndex();
    for (const row of packageRowModels) {
      const entry = installedIndex.get(row.id.toLowerCase());
      row.isInstalled = entry !== undefined;
      row.installedVersion = entry ? entry.installedPackage.version : '';
      row.installedVersionMetadata = row.versions?.find((version) => version.version === row.installedVersion);
      row.installedProjectPaths = entry ? [...entry.projectPaths] : [];
      row.isOutdated = row.isInstalled && row.installedVersion !== row.version;
    }
  }

  private loadInstalledVersionMetadata(packageRowModels: PackageRowModel[], sources: PackageSource[]): Observable<PackageRowModel[]> {
    const installedRows = packageRowModels.filter((row) => row.isInstalled);
    if (!installedRows.length) {
      return of(packageRowModels);
    }

    const rowsBySource = new Map<string, PackageRowModel[]>();
    for (const row of installedRows) {
      const group = rowsBySource.get(row.sourceUrl) ?? [];
      group.push(row);
      rowsBySource.set(row.sourceUrl, group);
    }

    const lookups = Array.from(rowsBySource.entries()).map(([sourceUrl, rows]) => {
      const source = sources.find((candidate) => candidate.url === sourceUrl);
      if (!source) {
        return of([] as PackageRowModel[]);
      }
      const requiredVersions = Object.fromEntries(rows.map((row) => [row.id.toLowerCase(), row.installedVersion]));
      return this.nugetService
        .searchByPackageIds(rows.map((row) => row.id), '', this._currentPrerelease, source, requiredVersions)
        .pipe(catchError(() => of([] as PackageRowModel[])));
    });

    return forkJoin(lookups).pipe(
      map((results) => {
        const metadataById = new Map(results.flat().map((result) => [result.id.toLowerCase(), result]));
        for (const row of installedRows) {
          row.installedVersionMetadata = metadataById.get(row.id.toLowerCase())?.versions?.find((v) => v.version === row.installedVersion);
        }
        return packageRowModels;
      })
    );
  }

  private mergeInstalledPackageRows(sourceResults: PackageRowModel[][], query: string): PackageRowModel[] {
    const localRows = this.createLocalInstalledPackageRows('');
    const packageRows = localRows.map((localRow) => {
      const packageId = localRow.id.toLowerCase();
      const sourceRow = sourceResults
        .map((rows) => rows.find((row) => row.id.toLowerCase() === packageId))
        .find((row) => row?.versions?.some((version) => version.version === localRow.installedVersion));
      return sourceRow ?? localRow;
    });

    this.setInstalledInformation(packageRows);
    return packageRows
      .filter((row) => row.sourceUrl !== '' || matchesLocalPackageQuery(row.id, query))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  private createLocalInstalledPackageRows(query: string): PackageRowModel[] {
    return Array.from(this.buildInstalledIndex().values())
      .map(({ installedPackage, projectPaths }) => {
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
          isInstalled: true,
          isOutdated: false,
          sourceUrl: '',
          versions: [installedVersionMetadata],
        };
      })
      .filter((row) => matchesLocalPackageQuery(row.id, query))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  private filterResultsToMatchCategory(packageRowModels: PackageRowModel[]): PackageRowModel[] {
    const currentCategory = this._currentCategory.value;
    if (currentCategory === Category.Updates) {
      return packageRowModels.filter((row) => row.isOutdated);
    }
    if (currentCategory === Category.Installed && this.showOnlyVulnerable) {
      return packageRowModels.filter((row) => {
        const installedVersion = row.versions?.find((version) => version.version === row.installedVersion);
        return (installedVersion?.vulnerabilities?.length ?? 0) > 0;
      });
    }
    return packageRowModels;
  }

  private buildInstalledIndex(): Map<string, InstalledEntry> {
    return buildInstalledIndexFromProjects(this._currentProjects.value);
  }

  private getProjectPathsForMessage(projectPaths: string[]): string[] | undefined {
    return this._currentProjects.value.length > 1 ? projectPaths : undefined;
  }

  private getTargetProjectPathsForInstall(packageId: string, targetVersion: string): string[] | undefined {
    if (this._currentProjects.value.length <= 1) {
      return undefined;
    }
    const normalizedId = packageId.toLowerCase();
    const selectedPaths = new Set(this._selectedProjectPaths.value);
    const pathsToChange = this._currentProjects.value
      .filter((project) => {
        if (!selectedPaths.has(project.fsPath)) {
          return false;
        }
        const installed = project.packages.find((pkg) => pkg.id.toLowerCase() === normalizedId);
        return installed?.version !== targetVersion;
      })
      .map((project) => project.fsPath);
    return pathsToChange.length > 0 ? pathsToChange : this._selectedProjectPaths.value;
  }
}

function buildInstalledIndexFromProjects(projects: Project[]): Map<string, InstalledEntry> {
  const index = new Map<string, InstalledEntry>();
  for (const project of projects) {
    for (const installedPackage of project.packages) {
      const key = installedPackage.id.toLowerCase();
      const existing = index.get(key);
      if (existing) {
        if (!existing.projectPaths.includes(project.fsPath)) {
          existing.projectPaths.push(project.fsPath);
        }
      } else {
        index.set(key, { installedPackage, projectPaths: [project.fsPath] });
      }
    }
  }
  return index;
}

function matchesLocalPackageQuery(packageId: string, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase().replace(/^packageid:\s*/, '').trim();
  return !normalizedQuery || packageId.toLowerCase().includes(normalizedQuery);
}
