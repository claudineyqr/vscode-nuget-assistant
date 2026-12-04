import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { disposeAll } from './disposables';
import {
  findCentralPackagesFile,
  isCentralPackageManagementEnabled,
  normalizePathForComparison,
  walkAncestors,
} from './fs-utils';

describe('fs-utils & disposables', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuget-assistant-fs-utils-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('walks ancestor directories in both leaf-to-root and root-to-leaf order', () => {
    const nested = path.join(tempDir, 'a', 'b');
    const leafToRoot = walkAncestors(nested, 'leaf-to-root');
    const rootToLeaf = walkAncestors(nested, 'root-to-leaf');

    expect(leafToRoot[0]).toBe(nested);
    expect(leafToRoot[1]).toBe(path.join(tempDir, 'a'));
    expect(rootToLeaf).toEqual([...leafToRoot].reverse());
  });

  it('finds the nearest Directory.Packages.props and detects central package management', () => {
    const projectDir = path.join(tempDir, 'src', 'App');
    fs.mkdirSync(projectDir, { recursive: true });
    const propsPath = path.join(tempDir, 'Directory.Packages.props');
    const content = '<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup></Project>';
    fs.writeFileSync(propsPath, content, 'utf8');

    expect(isCentralPackageManagementEnabled(content)).toBe(true);
    expect(isCentralPackageManagementEnabled('<Project />')).toBe(false);
    expect(findCentralPackagesFile(projectDir)).toBe(propsPath);
  });

  it('normalizes paths consistently and disposes all items via Disposable.from', () => {
    const resolved = normalizePathForComparison(path.join(tempDir, '.', 'file.csproj'));
    expect(resolved).toBe(
      process.platform === 'win32'
        ? path.resolve(tempDir, 'file.csproj').toLowerCase()
        : path.resolve(tempDir, 'file.csproj')
    );

    const first = { dispose: jest.fn() };
    const second = { dispose: jest.fn() };
    const list = [first, second];
    disposeAll(list);

    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(list).toHaveLength(0);
  });
});
