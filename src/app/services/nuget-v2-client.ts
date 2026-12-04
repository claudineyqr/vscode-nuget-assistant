import { catchError, forkJoin, map, Observable, of, switchMap } from 'rxjs';
import { PackageSource } from '../../shared/models/package-source';
import { formatErrorMessage } from '../../shared/utils/error-message';
import { NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';
import { CatalogEntry, createCatalogEntry } from '../models/package-meta';
import { PackageRowModel } from '../models/package-row-model';
import { VersionService } from './version.service';

export type TextRequester = (
  url: string,
  operation: string,
  sourceUrl: string,
  headers?: Record<string, string>
) => Observable<string>;

export type V2Diagnostics = {
  log: (message: string, severity?: 'information' | 'error') => void;
  createParsingError: (message: string) => NuGetDataParsingError;
};

type V2FeedPage = { entries: CatalogEntry[]; nextUrl?: string };

const V2_ACCEPT_HEADER =
  'application/atom+xml, application/atomsvc+xml, application/xml;q=0.9, application/json;q=0.8, */*;q=0.5';
const SEMVER_LEVEL = '2.0.0';

export function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

export function isPrereleaseVersion(version: string): boolean {
  return version.split('+')[0].includes('-');
}

export function catalogEntriesToPackageRow(
  catalogEntries: CatalogEntry[] | null,
  packageId: string,
  sourceUrl: string
): PackageRowModel | null {
  if (!catalogEntries?.length) {
    return null;
  }
  const latest = catalogEntries[0];
  return {
    id: packageId,
    version: latest.version,
    description: latest.description,
    authors: latest.authors,
    iconUrl: latest.iconUrl,
    verified: false,
    isInstalled: false,
    installedVersion: '',
    isOutdated: false,
    sourceUrl,
    versions: catalogEntries,
  };
}

export function filterAndSortPackageRows(packageRowResults: (PackageRowModel | null)[], query: string): PackageRowModel[] {
  const trimmedQuery = query.trim().toLowerCase();
  return packageRowResults
    .filter((result): result is PackageRowModel =>
      result !== null &&
      (!trimmedQuery ||
        result.id.toLowerCase().includes(trimmedQuery) ||
        (result.description ?? '').toLowerCase().includes(trimmedQuery))
    )
    .sort((left, right) => left.id.localeCompare(right.id));
}

export class NuGetV2Client {
  public constructor(
    private readonly versionService: VersionService,
    private readonly requestText: TextRequester,
    private readonly diagnostics: V2Diagnostics
  ) {}

  public search(query: string, includePrerelease: boolean, source: PackageSource, endpoint: string): Observable<PackageRowModel[]> {
    const url = buildV2OperationUrl(endpoint, 'Search()', {
      searchTerm: `'${escapeOData(query.trim())}'`,
      targetFramework: "''",
      includePrerelease: String(includePrerelease),
      semVerLevel: SEMVER_LEVEL,
    });

    return this.getAllEntries(url, source.name, 'V2 Search()', source.url).pipe(
      map((allEntries) => {
        const byId = new Map<string, CatalogEntry>();
        for (const entry of allEntries) {
          if (!includePrerelease && isPrereleaseVersion(entry.version)) {
            continue;
          }
          const key = entry.id.toLowerCase();
          const existing = byId.get(key);
          if (!existing || this.versionService.compareSemVers(entry.version, existing.version) < 0) {
            byId.set(key, entry);
          }
        }
        return Array.from(byId.values())
          .map((entry) => catalogEntriesToPackageRow([entry], entry.id, source.url))
          .filter((row): row is PackageRowModel => row !== null)
          .map((row) => ({ ...row, sourceName: source.name }));
      })
    );
  }

  public searchByPackageIds(
    packageIds: string[],
    query: string,
    includePrerelease: boolean,
    source: PackageSource,
    endpoint: string,
    requiredVersions: Record<string, string> = {}
  ): Observable<PackageRowModel[]> {
    const requests = packageIds.map((packageId) => {
      const url = buildV2OperationUrl(endpoint, 'FindPackagesById()', {
        id: `'${escapeOData(packageId)}'`,
        semVerLevel: SEMVER_LEVEL,
      });
      const requiredVersion = requiredVersions[packageId.toLowerCase()];
      return this.getAllEntries(url, source.name, 'V2 FindPackagesById()', source.url).pipe(
        map((entries) =>
          entries
            .filter((entry) => includePrerelease || !isPrereleaseVersion(entry.version) || entry.version === requiredVersion)
            .sort((left, right) => this.versionService.compareSemVers(left.version, right.version))
        ),
        map((entries) => catalogEntriesToPackageRow(entries, packageId, source.url)),
        catchError((error: unknown) => {
          this.diagnostics.log(
            `V2 version lookup for package "${packageId}" in source "${source.name}" failed: ${formatErrorMessage(error)}`,
            'error'
          );
          return of(null);
        })
      );
    });
    return forkJoin(requests).pipe(map((results) => filterAndSortPackageRows(results, query)));
  }

  private getAllEntries(
    url: string,
    sourceName: string,
    operation: string,
    sourceUrl: string,
    visited = new Set<string>(),
    entries: CatalogEntry[] = []
  ): Observable<CatalogEntry[]> {
    if (visited.has(url)) {
      return of(entries);
    }
    visited.add(url);
    return this.requestText(url, `${operation} (${sourceName})`, sourceUrl, { Accept: V2_ACCEPT_HEADER }).pipe(
      switchMap((body) => {
        const page = this.parseFeedPage(body, url);
        const allEntries = [...entries, ...page.entries];
        return page.nextUrl
          ? this.getAllEntries(page.nextUrl, sourceName, operation, sourceUrl, visited, allEntries)
          : of(allEntries);
      })
    );
  }

  private parseFeedPage(payloadText: string, currentUrl: string): V2FeedPage {
    const trimmed = payloadText.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const payload = JSON.parse(trimmed) as Record<string, unknown>;
        const data = (payload['d'] ?? payload) as Record<string, unknown>;
        const rawEntries = (data['results'] ?? data['value'] ?? (Array.isArray(data) ? data : [])) as Array<Record<string, unknown>>;
        const entries = rawEntries.map(mapV2JsonEntry).filter((entry): entry is CatalogEntry => entry !== null);
        const next = (data['__next'] ?? data['@odata.nextLink'] ?? payload['@odata.nextLink']) as string | undefined;
        return { entries, nextUrl: next ? new URL(next, currentUrl).toString() : undefined };
      } catch (error) {
        throw this.diagnostics.createParsingError(`The NuGet V2 source returned invalid JSON: ${formatErrorMessage(error)}`);
      }
    }

    const document = new DOMParser().parseFromString(payloadText, 'application/xml');
    if (document.getElementsByTagName('parsererror').length) {
      throw this.diagnostics.createParsingError('The NuGet V2 source returned malformed XML.');
    }
    const nextHref = Array.from(document.getElementsByTagName('*'))
      .find((element) => element.localName.toLowerCase() === 'link' && element.getAttribute('rel')?.toLowerCase() === 'next')
      ?.getAttribute('href');
    return {
      entries: parseV2AtomEntries(document),
      nextUrl: nextHref ? new URL(nextHref, currentUrl).toString() : undefined,
    };
  }
}

function buildV2OperationUrl(sourceUrl: string, operation: string, parameters: Record<string, string>): string {
  const url = new URL(sourceUrl);
  const path = trimTrailingSlashes(url.pathname);
  const lastSlash = path.lastIndexOf('/');
  const lastSegment = path.slice(lastSlash + 1).toLowerCase();
  const basePath = ['packages', 'search()', 'findpackagesbyid()'].includes(lastSegment) ? path.slice(0, lastSlash) : path;
  url.pathname = `${trimTrailingSlashes(basePath)}/${operation}`;
  Object.entries(parameters).forEach(([key, value]) => url.searchParams.set(key, value));
  return url.toString();
}

export function mapV2JsonEntry(item: Record<string, unknown>): CatalogEntry | null {
  const id = typeof (item['Id'] ?? item['id']) === 'string' ? String(item['Id'] ?? item['id']) : '';
  const version = typeof (item['Version'] ?? item['version']) === 'string' ? String(item['Version'] ?? item['version']) : '';
  if (!id || !version) {
    return null;
  }
  const unwrap = (value: unknown): string => {
    if (value && typeof value === 'object' && '__metadata' in value) {
      const text = (value as Record<string, unknown>)['__text'];
      return typeof text === 'string' ? text : '';
    }
    return typeof value === 'string' ? value : '';
  };
  return createCatalogEntry({
    '@id': typeof item['@id'] === 'string' ? item['@id'] : '',
    id,
    version,
    description: unwrap(item['Description']),
    authors: unwrap(item['Authors']),
    iconUrl: unwrap(item['IconUrl']),
    licenseUrl: unwrap(item['LicenseUrl']),
    projectUrl: unwrap(item['ProjectUrl']),
    tags: unwrap(item['Tags']),
    published: unwrap(item['Published']),
    listed: item['Listed'] !== false,
  });
}

function parseV2AtomEntries(document: Document): CatalogEntry[] {
  return Array.from(document.getElementsByTagName('*'))
    .filter((element) => element.localName.toLowerCase() === 'entry')
    .map((entry) => {
      const props = Array.from(entry.getElementsByTagName('*')).find((el) => el.localName.toLowerCase() === 'properties');
      const values = new Map<string, string>();
      if (props) {
        Array.from(props.children).forEach((el) => values.set(el.localName.toLowerCase(), el.textContent ?? ''));
      }
      const value = (name: string): string => values.get(name) ?? '';
      const published = Array.from(entry.getElementsByTagName('*')).find((el) => el.localName.toLowerCase() === 'published')?.textContent ?? '';
      return createCatalogEntry({
        id: value('id'),
        version: value('version'),
        description: value('description'),
        authors: value('authors'),
        iconUrl: value('iconurl'),
        licenseUrl: value('licenseurl'),
        projectUrl: value('projecturl'),
        tags: value('tags'),
        published,
      });
    })
    .filter((entry) => Boolean(entry.id && entry.version));
}

function escapeOData(value: string): string {
  return value.replaceAll("'", "''");
}
