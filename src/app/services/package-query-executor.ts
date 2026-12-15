import { catchError, forkJoin, map, Observable, of, switchMap } from 'rxjs';
import { PackageSource } from '../../shared/models/package-source';
import { Project } from '../../shared/models/project';
import { Category } from '../models/category';
import { ALL_PACKAGE_SOURCES, NUGET_ORG } from '../models/constants';
import { CatalogEntry } from '../models/package-meta';
import { PackageRowModel } from '../models/package-row-model';
import {
  applyInstalledInformation,
  buildPackageIndexSnapshot,
  buildRequiredVersionsMap,
  collectIndexedPackageIds,
  createLocalInstalledRows,
  filterPackagesByCategory,
  mergeInstalledRows,
} from './installed-package-index';
import { NuGetApiService } from './nuget-api.service';

export interface PackageQueryRequest {
  category: Category;
  query: string;
  prerelease: boolean;
  source: PackageSource;
  configuredSources: PackageSource[];
  projects: Project[];
  showTransitive: boolean;
  showOnlyVulnerable: boolean;
}

export class PackageQueryExecutor {
  public constructor(private readonly nugetService: NuGetApiService) {}

  public executeQuery(request: PackageQueryRequest): Observable<PackageRowModel[]> {
    if (request.category === Category.Browse) {
      return this.queryBrowse(request);
    }
    if (request.category === Category.Installed) {
      return this.queryInstalled(request);
    }
    return this.queryUpdates(request);
  }

  public loadPackageVersions(
    selectedPackage: PackageRowModel,
    source: PackageSource,
    prerelease: boolean
  ): Observable<CatalogEntry[]> {
    const requiredVersions = selectedPackage.isInstalled || selectedPackage.isTransitive
      ? { [selectedPackage.id.toLowerCase()]: selectedPackage.installedVersion }
      : undefined;
    const request$ = requiredVersions
      ? this.nugetService.searchByPackageIds([selectedPackage.id], '', prerelease, source, requiredVersions)
      : this.nugetService.searchByPackageIds([selectedPackage.id], '', prerelease, source);

    return request$.pipe(map((results) => results[0]?.versions ?? []));
  }

  private queryBrowse(request: PackageQueryRequest): Observable<PackageRowModel[]> {
    const isAllSources = request.source === ALL_PACKAGE_SOURCES;
    const sources = resolveQuerySources(request);
    const snapshot = buildPackageIndexSnapshot(request.projects, false);
    const search$ = isAllSources
      ? this.nugetService.searchAll(request.query, request.prerelease, sources)
      : this.nugetService.search(request.query, request.prerelease, request.source);

    return search$.pipe(
      map((rows) => {
        if (request.projects.length > 0) {
          applyInstalledInformation(rows, snapshot);
        }
        return rows;
      }),
      switchMap((rows) => this.loadInstalledVersionMetadata(rows, sources, request.prerelease)),
      catchError(() => of([] as PackageRowModel[]))
    );
  }

  private queryInstalled(request: PackageQueryRequest): Observable<PackageRowModel[]> {
    const snapshot = buildPackageIndexSnapshot(request.projects, request.showTransitive);
    const packageIds = collectIndexedPackageIds(snapshot);
    if (!packageIds.length) {
      return of([]);
    }

    const sources = resolveQuerySources(request);
    const requiredVersions = buildRequiredVersionsMap(snapshot);
    const sourceSearches = sources.map((packageSource) =>
      this.nugetService
        .searchByPackageIds(packageIds, request.query, request.prerelease, packageSource, requiredVersions)
        .pipe(catchError(() => of([] as PackageRowModel[])))
    );

    return forkJoin(sourceSearches).pipe(
      map((sourceResults) =>
        filterPackagesByCategory(
          mergeInstalledRows(sourceResults, request.query, snapshot),
          Category.Installed,
          request.showOnlyVulnerable
        )
      ),
      catchError(() =>
        of(
          filterPackagesByCategory(
            createLocalInstalledRows(request.query, snapshot),
            Category.Installed,
            request.showOnlyVulnerable
          )
        )
      )
    );
  }

  private queryUpdates(request: PackageQueryRequest): Observable<PackageRowModel[]> {
    const snapshot = buildPackageIndexSnapshot(request.projects, false);
    const packageIds = collectIndexedPackageIds(snapshot);
    if (!packageIds.length) {
      return of([]);
    }

    const isAllSources = request.source === ALL_PACKAGE_SOURCES;
    const sources = resolveQuerySources(request);
    const requiredVersions = buildRequiredVersionsMap(snapshot);
    const search$ = isAllSources
      ? this.nugetService.searchByPackageIdsAll(packageIds, request.query, request.prerelease, sources, requiredVersions)
      : this.nugetService.searchByPackageIds(packageIds, request.query, request.prerelease, request.source, requiredVersions);

    return search$.pipe(
      map((rows) => {
        if (request.projects.length > 0) {
          applyInstalledInformation(rows, snapshot);
        }
        return filterPackagesByCategory(rows, Category.Updates, false);
      }),
      catchError(() => of([] as PackageRowModel[]))
    );
  }

  private loadInstalledVersionMetadata(
    packageRowModels: PackageRowModel[],
    sources: PackageSource[],
    prerelease: boolean
  ): Observable<PackageRowModel[]> {
    const installedRows = packageRowModels.filter((row) => row.isInstalled);
    if (!installedRows.length) {
      return of(packageRowModels);
    }

    const rowsBySource = groupRowsBySourceUrl(installedRows);
    const lookups = Array.from(rowsBySource.entries()).map(([sourceUrl, rows]) =>
      this.lookupSourceInstalledMetadata(sourceUrl, rows, sources, prerelease)
    );

    return forkJoin(lookups).pipe(
      map((results) => {
        const metadataById = new Map(results.flat().map((result) => [result.id.toLowerCase(), result]));
        for (const row of installedRows) {
          row.installedVersionMetadata = metadataById
            .get(row.id.toLowerCase())
            ?.versions?.find((version) => version.version === row.installedVersion);
        }
        return packageRowModels;
      })
    );
  }

  private lookupSourceInstalledMetadata(
    sourceUrl: string,
    rows: PackageRowModel[],
    sources: PackageSource[],
    prerelease: boolean
  ): Observable<PackageRowModel[]> {
    const source = sources.find((candidate) => candidate.url === sourceUrl);
    if (!source) {
      return of([]);
    }
    const requiredVersions = Object.fromEntries(rows.map((row) => [row.id.toLowerCase(), row.installedVersion]));
    return this.nugetService
      .searchByPackageIds(
        rows.map((row) => row.id),
        '',
        prerelease,
        source,
        requiredVersions
      )
      .pipe(catchError(() => of([] as PackageRowModel[])));
  }
}

function resolveQuerySources(request: PackageQueryRequest): PackageSource[] {
  if (request.configuredSources.length > 0) {
    return request.configuredSources;
  }
  return [request.source === ALL_PACKAGE_SOURCES ? NUGET_ORG : request.source];
}

function groupRowsBySourceUrl(rows: PackageRowModel[]): Map<string, PackageRowModel[]> {
  const rowsBySource = new Map<string, PackageRowModel[]>();
  for (const row of rows) {
    const group = rowsBySource.get(row.sourceUrl) ?? [];
    group.push(row);
    rowsBySource.set(row.sourceUrl, group);
  }
  return rowsBySource;
}
