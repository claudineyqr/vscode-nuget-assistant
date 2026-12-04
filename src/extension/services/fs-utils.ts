import * as fs from 'node:fs';
import * as path from 'node:path';

const CENTRAL_PACKAGE_MANAGEMENT_ENABLED_PATTERN =
  /<ManagePackageVersionsCentrally\b[^>]*>\s*true\s*<\/ManagePackageVersionsCentrally>/i;

export function normalizePathForComparison(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function walkAncestors(startFolder: string, order: 'leaf-to-root' | 'root-to-leaf' = 'leaf-to-root'): string[] {
  const folders: string[] = [];
  let current = startFolder;
  while (true) {
    folders.push(current);
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return order === 'root-to-leaf' ? folders.reverse() : folders;
}

export function isCentralPackageManagementEnabled(content: string): boolean {
  return CENTRAL_PACKAGE_MANAGEMENT_ENABLED_PATTERN.test(content);
}

export function findCentralPackagesFile(startFolder: string): string | undefined {
  for (const folder of walkAncestors(startFolder, 'leaf-to-root')) {
    const candidate = path.join(folder, 'Directory.Packages.props');
    if (!fs.existsSync(candidate)) {
      continue;
    }
    const content = fs.readFileSync(candidate, 'utf8');
    if (/<PackageVersion\b/i.test(content) || isCentralPackageManagementEnabled(content)) {
      return candidate;
    }
  }
  return undefined;
}
