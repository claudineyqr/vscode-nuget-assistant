import { Injectable } from '@angular/core';
import { catchError, forkJoin, from, map, mergeMap, Observable, of, switchMap, tap, throwError, toArray } from 'rxjs';
import { PackageSource } from '../../shared/models/package-source';
import { NuGetDiagnosticMessage } from '../../shared/models/ui-message';
import { formatErrorMessage, sanitizeUrl } from '../../shared/utils/error-message';
import { isNuGetDataParsingError, NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';
import { ApiIndexResponse, ApiResource } from '../models/api-index-response';
import { CatalogEntry, createCatalogEntry, PackageMetaResponse, RegistrationLeaf, RegistrationPage } from '../models/package-meta';
import { PackageRowModel } from '../models/package-row-model';
import { PackageSearchResult, SearchResults } from '../models/search-results';
import {
  catalogEntriesToPackageRow,
  filterAndSortPackageRows,
  isPrereleaseVersion,
  trimTrailingSlashes,
} from './nuget-feed.utils';
import { NuGetV2Client } from './nuget-v2-client';
import { VersionService } from './version.service';
import { VscodeService } from './vscode.service';

type SourceApi =
  | { protocol: 'v2'; endpoint: string }
  | { protocol: 'v3'; endpoint?: string; flatContainerEndpoint?: string };

const SEARCH_QUERY_ENDPOINTS = [
  'SearchQueryService/3.5.0',
  'SearchQueryService/3.0.0-rc',
  'SearchQueryService/3.0.0-beta',
  'SearchQueryService',
];

const REGISTRATIONS_ENDPOINTS = [
  'RegistrationsBaseUrl/Versioned',
  'RegistrationsBaseUrl/3.6.0',
  'RegistrationsBaseUrl/3.4.0',
  'RegistrationsBaseUrl/3.0.0-rc',
  'RegistrationsBaseUrl/3.0.0-beta',
  'RegistrationsBaseUrl',
];

const MAX_CONCURRENT_PACKAGE_LOOKUPS = 16;

@Injectable({
  providedIn: 'root',
})
export class NuGetApiService {
  private readonly v2Client: NuGetV2Client;

  constructor(private readonly versionService: VersionService, private readonly vscodeService: VscodeService) {
    this.v2Client = new NuGetV2Client(
      versionService,
      (url, operation, sourceUrl, headers) => this.requestText(url, operation, sourceUrl, headers),
      {
        log: (message, severity) => this.logDiagnostic(message, severity),
        createParsingError: (message) => this.createDataParsingError(message),
      }
    );
  }

  public search(query: string, prerelease: boolean, source: PackageSource): Observable<PackageRowModel[]> {
    return this.getSourceApi(source.url, SEARCH_QUERY_ENDPOINTS).pipe(
      switchMap((api) =>
        api.protocol === 'v2'
          ? this.v2Client.search(query, prerelease, source, api.endpoint)
          : this.requestJson<SearchResults>(
              api.endpoint!,
              'V3 search',
              source.url,
              { q: query, prerelease, semVerLevel: '2.0.0' }
            ).pipe(map((results) => mapSearchResultsToPackageRows(results.data, source.url, source.name)))
      ),
      catchError((error: unknown) => {
        if (!isNuGetDataParsingError(error)) {
          this.logDiagnostic(`Search in source "${source.name}" failed: ${formatErrorMessage(error)}`, 'error');
        }
        return throwError(() => error);
      })
    );
  }

  public searchAll(query: string, prerelease: boolean, sources: PackageSource[]): Observable<PackageRowModel[]> {
    return forkJoin(sources.map((source) => this.search(query, prerelease, source).pipe(catchError(() => of([]))))).pipe(
      map(mergeBrowseSearchResults)
    );
  }

  public searchByPackageIds(
    packageIds: string[],
    query: string,
    prerelease: boolean,
    source: PackageSource,
    requiredVersions: Record<string, string> = {}
  ): Observable<PackageRowModel[]> {
    return this.getSourceApi(source.url, REGISTRATIONS_ENDPOINTS, true).pipe(
      switchMap((api) =>
        api.protocol === 'v2'
          ? this.v2Client.searchByPackageIds(packageIds, query, prerelease, source, api.endpoint, requiredVersions)
          : this.executeMetadataGets(packageIds, query, prerelease, api.endpoint, source.url, api.flatContainerEndpoint, requiredVersions)
      ),
      catchError((error: unknown) => {
        if (!isNuGetDataParsingError(error)) {
          this.logDiagnostic(`Version lookup for source "${source.name}" failed: ${formatErrorMessage(error)}`, 'error');
        }
        return throwError(() => error);
      })
    );
  }

  public searchByPackageIdsAll(
    packageIds: string[],
    query: string,
    prerelease: boolean,
    sources: PackageSource[],
    requiredVersions: Record<string, string> = {}
  ): Observable<PackageRowModel[]> {
    return forkJoin(
      sources.map((source) => this.searchByPackageIds(packageIds, query, prerelease, source, requiredVersions).pipe(catchError(() => of([]))))
    ).pipe(map(mergeSearchResults));
  }

  private executeMetadataGets(
    packageIds: string[],
    query: string,
    includePrerelease: boolean,
    metaApiUrl: string | undefined,
    sourceUrl: string,
    flatContainerEndpoint?: string,
    requiredVersions: Record<string, string> = {}
  ): Observable<PackageRowModel[]> {
    if (!packageIds.length) {
      return of([]);
    }

    return from(packageIds).pipe(
      mergeMap((packageId) => {
        const registrationResponse: Observable<PackageMetaResponse | null> = metaApiUrl
          ? this.requestJson<PackageMetaResponse>(
              new URL(`${packageId.toLowerCase()}/index.json`, metaApiUrl).toString(),
              'V3 package registration',
              sourceUrl
            )
          : of(null);

        return registrationResponse.pipe(
          catchError(() => of(null)),
          switchMap((packageMeta) => {
            if (Array.isArray(packageMeta?.items)) {
              this.logDiagnostic(`V3 package registration index for ${packageId} contains ${packageMeta.items.length} page(s).`);
              return this.getRegistrationLeafs(packageMeta, sourceUrl);
            }
            if (flatContainerEndpoint) {
              const keys = packageMeta && typeof packageMeta === 'object' ? Object.keys(packageMeta).join(', ') : 'no JSON object';
              this.logDiagnostic(`V3 package registration for ${packageId} has no items array (fields: ${keys}); using the flat container.`);
              return this.getFlatContainerEntries(packageId, flatContainerEndpoint, sourceUrl);
            }
            this.logDiagnostic(`V3 package registration did not include an items array for ${packageId}.`);
            return of(null);
          }),
          map((leafs) =>
            Array.isArray(leafs)
              ? this.filterAndSortCatalogEntries(leafs, includePrerelease, requiredVersions[packageId.toLowerCase()])
              : null
          ),
          map((catalogEntries) => {
            this.logDiagnostic(`Version lookup for ${packageId} produced ${catalogEntries?.length ?? 0} version(s).`);
            return catalogEntriesToPackageRow(catalogEntries, packageId, sourceUrl);
          }),
          catchError((error: unknown) => {
            this.logDiagnostic(
              `Version lookup for package "${packageId}" in source "${sanitizeUrl(sourceUrl)}" failed: ${formatErrorMessage(error)}`,
              'error'
            );
            return of(null);
          })
        );
      }, MAX_CONCURRENT_PACKAGE_LOOKUPS),
      toArray(),
      map((results) => filterAndSortPackageRows(results, query))
    );
  }

  private getFlatContainerEntries(
    packageId: string,
    flatContainerEndpoint: string,
    sourceUrl: string
  ): Observable<RegistrationLeaf[] | null> {
    const versionsUrl = new URL(`${packageId.toLowerCase()}/index.json`, flatContainerEndpoint).toString();
    return this.requestJson<PackageMetaResponse & { versions?: string[] }>(versionsUrl, 'V3 flat container versions', sourceUrl).pipe(
      switchMap((response) => {
        if (Array.isArray(response?.items)) {
          return this.getRegistrationLeafs(response, sourceUrl);
        }
        const versions = Array.isArray(response?.versions) ? response.versions : [];
        return of(versions.map((version) => ({ '@id': '', catalogEntry: createCatalogEntry({ id: packageId, version }) })));
      })
    );
  }

  private getRegistrationLeafs(packageMeta: PackageMetaResponse | null, sourceUrl: string): Observable<RegistrationLeaf[] | null> {
    if (packageMeta === null || !Array.isArray(packageMeta.items)) {
      return of(null);
    }

    const requests = packageMeta.items.map((page) =>
      page.items
        ? of(page.items)
        : this.requestJson<RegistrationPage>(page['@id'], 'V3 registration page', sourceUrl).pipe(
            catchError((error: unknown) => {
              this.logDiagnostic(
                `V3 registration page lookup failed for ${sanitizeUrl(page['@id'])}: ${formatErrorMessage(error)}`,
                'error'
              );
              return of(undefined);
            }),
            map((registrationPage) => registrationPage?.items ?? [])
          )
    );

    return forkJoin(requests).pipe(map((pages) => pages.flat()));
  }

  private filterAndSortCatalogEntries(
    registrationLeafs: RegistrationLeaf[],
    includePrerelease: boolean,
    requiredVersion?: string
  ): CatalogEntry[] {
    return registrationLeafs
      .map((leaf) => leaf.catalogEntry)
      .filter((entry) => entry.version === requiredVersion || ((includePrerelease || !isPrereleaseVersion(entry.version)) && entry.listed !== false))
      .sort((left, right) => this.versionService.compareSemVers(left.version, right.version));
  }

  private getSourceApi(sourceUrl: string, preferredEndpoints: string[], allowFlatContainerOnly = false): Observable<SourceApi> {
    return this.requestText(sourceUrl, 'NuGet service index', sourceUrl).pipe(
      map((body) => {
        let index: ApiIndexResponse;
        try {
          index = JSON.parse(body) as ApiIndexResponse;
        } catch (error) {
          if (/<(?:\w+:)?(?:feed|service)\b/i.test(body)) {
            const document = new DOMParser().parseFromString(body, 'application/xml');
            if (document.getElementsByTagName('parsererror').length) {
              throw this.createDataParsingError(`NuGet service index returned invalid XML: ${formatErrorMessage(error)}`);
            }
            const serviceElement = Array.from(document.getElementsByTagName('*')).find((el) => el.localName.toLowerCase() === 'service');
            const xmlBase = serviceElement?.getAttribute('xml:base') ?? serviceElement?.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'base');
            const endpoint = xmlBase ? new URL(xmlBase, sourceUrl).toString() : trimTrailingSlashes(sourceUrl);
            return { protocol: 'v2', endpoint } satisfies SourceApi;
          }
          throw this.createDataParsingError(`NuGet service index returned invalid JSON or XML: ${formatErrorMessage(error)}`);
        }

        const resources = index.resources ?? [];
        const found = findPreferredResource(resources, preferredEndpoints);
        const flatContainer = resources.find((resource) => resource['@type'].startsWith('PackageBaseAddress/'));
        if (!found && !(allowFlatContainerOnly && flatContainer)) {
          throw new Error(`The package source "${sourceUrl}" does not expose the required NuGet V3 resource.`);
        }
        return { protocol: 'v3', endpoint: found?.['@id'], flatContainerEndpoint: flatContainer?.['@id'] } satisfies SourceApi;
      })
    );
  }

  private requestJson<T>(
    url: string,
    operation: string,
    sourceUrl: string,
    params?: Record<string, string | boolean>
  ): Observable<T> {
    return this.requestText(url, operation, sourceUrl, {}, params).pipe(
      map((body) => {
        try {
          return JSON.parse(body) as T;
        } catch (error) {
          throw this.createDataParsingError(`${operation}: response contained invalid JSON: ${formatErrorMessage(error)}`);
        }
      })
    );
  }

  private requestText(
    url: string,
    operation: string,
    sourceUrl: string,
    headers: Record<string, string> = {},
    params?: Record<string, string | boolean>
  ): Observable<string> {
    this.logDiagnostic(`${operation}: GET ${sanitizeUrl(url)}`);
    const requestUrl = new URL(url);
    Object.entries(params ?? {}).forEach(([name, value]) => requestUrl.searchParams.set(name, String(value)));
    return this.vscodeService.requestText(requestUrl.toString(), sourceUrl, headers).pipe(
      tap({ next: () => this.logDiagnostic(`${operation}: response received from ${sanitizeUrl(url)}`) }),
      catchError((error: unknown) => {
        if (!isNuGetDataParsingError(error)) {
          this.logDiagnostic(`${operation}: failed for ${sanitizeUrl(url)} - ${formatErrorMessage(error)}`);
        }
        return throwError(() => error);
      })
    );
  }

  private createDataParsingError(message: string): NuGetDataParsingError {
    this.logDiagnostic(message, 'error');
    return new NuGetDataParsingError(message);
  }

  private logDiagnostic(message: string, severity: NuGetDiagnosticMessage['severity'] = 'information'): void {
    this.vscodeService.postMessage({ command: 'nuget-diagnostic', message, severity } as NuGetDiagnosticMessage);
  }
}

function findPreferredResource(resources: ApiResource[], preferredEndpoints: string[]): ApiResource | undefined {
  for (const endpointType of preferredEndpoints) {
    const found = resources.find((resource) => resource['@type'] === endpointType);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function mapSearchResultsToPackageRows(
  packageSearchResults: PackageSearchResult[],
  sourceUrl: string,
  sourceName: string
): PackageRowModel[] {
  return packageSearchResults.map((result) => ({
    ...result,
    isInstalled: false,
    installedVersion: '',
    isOutdated: false,
    sourceName,
    sourceUrl,
    versions: undefined,
  }));
}

function mergeBrowseSearchResults(results: PackageRowModel[][]): PackageRowModel[] {
  const unique = new Map<string, PackageRowModel>();
  for (const result of results.flat()) {
    const key = `${result.id.toLowerCase()}\u0000${result.sourceUrl}`;
    if (!unique.has(key)) {
      unique.set(key, result);
    }
  }
  return Array.from(unique.values());
}

function mergeSearchResults(results: PackageRowModel[][]): PackageRowModel[] {
  const unique = new Map<string, PackageRowModel>();
  for (const result of results.flat()) {
    const key = result.id.toLowerCase();
    if (!unique.has(key)) {
      unique.set(key, result);
    }
  }
  return Array.from(unique.values()).sort((left, right) => left.id.localeCompare(right.id));
}
