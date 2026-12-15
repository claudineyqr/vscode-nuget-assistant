import { comparePackageVersions } from './package-version';

describe('comparePackageVersions', () => {
  it('compares numeric segments including 4-part versions and build metadata', () => {
    expect(comparePackageVersions('1.2.3', '1.2.3')).toBe(0);
    expect(comparePackageVersions('1.2.3+build.1', '1.2.3+build.2')).toBe(0);
    expect(comparePackageVersions('1.2.4', '1.2.3')).toBe(1);
    expect(comparePackageVersions('1.2.3', '1.10.0')).toBe(-1);
    expect(comparePackageVersions('1.2.3.1', '1.2.3')).toBe(1);
  });

  it('orders release versions above prerelease versions and compares prerelease tokens', () => {
    expect(comparePackageVersions('2.0.0', '2.0.0-rc.1')).toBe(1);
    expect(comparePackageVersions('2.0.0-rc.1', '2.0.0')).toBe(-1);
    expect(comparePackageVersions('2.0.0-beta.2', '2.0.0-beta.10')).toBe(-1);
    expect(comparePackageVersions('2.0.0-beta.10', '2.0.0-beta.2')).toBe(1);
    expect(comparePackageVersions('2.0.0-1', '2.0.0-alpha')).toBe(-1);
    expect(comparePackageVersions('2.0.0-alpha', '2.0.0-1')).toBe(1);
    expect(comparePackageVersions('2.0.0-alpha', '2.0.0-beta')).toBe(-1);
    expect(comparePackageVersions('2.0.0-alpha', '2.0.0-alpha.1')).toBe(-1);
    expect(comparePackageVersions('2.0.0-alpha.1', '2.0.0-alpha')).toBe(1);
  });
});
