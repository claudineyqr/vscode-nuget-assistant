import { CatalogEntry } from '../models/package-meta';
import { PackageRowModel } from '../models/package-row-model';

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
