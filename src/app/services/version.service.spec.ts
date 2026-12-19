import { TestBed } from '@angular/core/testing';

import { VersionService } from './version.service';

describe('VersionService', () => {
  let service: VersionService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(VersionService);
  });

  test.each([
    { v1: '1.2.0', v2: '1.1.0', expected: -1 },
    { v1: '1.1.0', v2: '1.1.0', expected: 0 },
    { v1: '1.0.0', v2: '1.1.0', expected: 1 },
  ])('should directly compare valid semver versions', ({ v1, v2, expected }) => {
    const result = service.compareSemVers(v1, v2);

    expect(result).toBe(expected);
  });

  it('should return 0 when semver cannot coerce the versions', () => {
    const result = service.compareSemVers('invalid.version', 'another.invalid.version');

    expect(result).toBe(0);
  });

  it('does not coerce empty strings into version zero', () => {
    expect(service.compareSemVers('', '1.0.0')).toBe(0);
  });

  it('compares coerced non-semver versions in descending order when normalized versions differ', () => {
    expect(service.compareSemVers('release-2.0.0', 'release-1.0.0')).toBe(-1);
    expect(service.compareSemVers('release-1.0.0', 'release-2.0.0')).toBe(1);
  });

  it('compares revision numbers when prefixed versions normalize to the same release', () => {
    expect(service.compareSemVers('release-1.0.0.23', 'release-1.0.0.5')).toBe(-1);
    expect(service.compareSemVers('release-1.0.0.5', 'release-1.0.0.23')).toBe(1);
    expect(service.compareSemVers('release-1.0.0.23', 'release-1.0.0.23')).toBe(0);
  });
});
