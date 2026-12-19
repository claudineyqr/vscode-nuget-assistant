import { TestBed } from '@angular/core/testing';
import { of, skip, Subject, take, throwError, zip } from 'rxjs';
import { Category } from '../models/category';
import { PackageRowModel } from '../models/package-row-model';
import { CatalogEntry } from '../models/package-meta';
import { PackageSource } from '../../shared/models/package-source';
import { Project, ProjectSet } from '../../shared/models/project';
import { ALL_PACKAGE_SOURCES } from '../models/constants';
import { NuGetApiService } from './nuget-api.service';
import { PackageManagerService } from './package-manager.service';
import { VscodeService } from './vscode.service';

describe('PackageManagerService', () => {
  let service: PackageManagerService;

  let nugetApiServiceMock: { search: jest.Mock; searchAll: jest.Mock; searchByPackageIds: jest.Mock; searchByPackageIdsAll: jest.Mock };

  let vscodeServiceMock: { postMessage: jest.Mock; postMessages: jest.Mock };

  beforeEach(() => {
    nugetApiServiceMock = {
      search: jest.fn(),
      searchAll: jest.fn(),
      searchByPackageIds: jest.fn(),
      searchByPackageIdsAll: jest.fn(),
    };
    vscodeServiceMock = {
      postMessage: jest.fn(),
      postMessages: jest.fn(),
    };
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: NuGetApiService, useValue: nugetApiServiceMock },
        { provide: VscodeService, useValue: vscodeServiceMock },
      ],
    });
    service = TestBed.inject(PackageManagerService);
  });

  test('requests a package ID search using the NuGet query syntax', () => {
    const requestedQueries: string[] = [];
    service.packageSearchRequested.subscribe((query) => requestedQueries.push(query));

    service.requestPackageSearch('AutoMapper');

    expect(requestedQueries).toEqual(['packageid:AutoMapper']);
  });

  test('cancelOngoingRequests unsubscribes pending searches and package detail lookups', () => {
    const source = getMockPackageSource();
    const pendingSearch = new Subject<PackageRowModel[]>();
    const pendingDetails = new Subject<PackageRowModel[]>();
    nugetApiServiceMock.search.mockReturnValue(pendingSearch);
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(pendingDetails);

    service.queryForPackages('', false, source);
    service.changeCurrentSelectedPackage(getMockApiPackages()[0]);

    expect(pendingSearch.observed).toBe(true);
    expect(pendingDetails.observed).toBe(true);

    service.cancelOngoingRequests();

    expect(pendingSearch.observed).toBe(false);
    expect(pendingDetails.observed).toBe(false);
  });

  test('changeCurrentProject updates loaded currentPackages in place even when project packages become empty', () => {
    const source = getMockPackageSource();
    const loadedPackages = getMockApiPackages();
    const project = getMockCurrentProject();
    nugetApiServiceMock.search.mockReturnValue(of(loadedPackages));
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(of([]));

    service.changeCurrentProject(project);
    service.queryForPackages('', false, source);

    expect(loadedPackages[0].isInstalled).toBe(true);
    expect(loadedPackages[0].installedVersion).toBe('0.9.0');
    expect(loadedPackages[0].isOutdated).toBe(true);

    service.changeCurrentProject({ ...project, packages: [] });

    expect(loadedPackages[0].isInstalled).toBe(false);
    expect(loadedPackages[0].installedVersion).toBe('');
    expect(loadedPackages[0].isOutdated).toBe(false);
    expect(loadedPackages[1].isInstalled).toBe(false);
    expect(loadedPackages[1].installedVersion).toBe('');
  });

  test('changeCurrentProjectSet prunes selectedProjectPaths to available solution projects', () => {
    const firstProject: Project = { name: 'First.csproj', fsPath: '/sln/First.csproj', packages: [] };
    const secondProject: Project = { name: 'Second.csproj', fsPath: '/sln/Second.csproj', packages: [] };
    service.setSelectedProjectPaths(['/sln/First.csproj', '/sln/Removed.csproj', '/sln/Second.csproj']);

    let selectedPaths: string[] = [];
    const subscription = service.selectedProjectPaths.subscribe((paths) => {
      selectedPaths = paths;
    });

    service.changeCurrentProjectSet({
      name: 'Sample.sln',
      fsPath: '/sln/Sample.sln',
      projects: [firstProject, secondProject],
    });
    subscription.unsubscribe();

    expect(selectedPaths).toEqual(['/sln/First.csproj', '/sln/Second.csproj']);
  });

  test('tracks whether the current context is a solution', () => {
    const firstProject = getMockCurrentProject();
    const projectSet: ProjectSet = {
      name: 'Sample.sln',
      fsPath: '/path/Sample.sln',
      projects: [firstProject],
    };

    const values: boolean[] = [];
    const subscription = service.isSolutionMode.subscribe((isSolutionMode) => values.push(isSolutionMode));
    service.changeCurrentProjectSet(projectSet);
    service.changeCurrentProject(firstProject);
    subscription.unsubscribe();

    expect(values).toEqual([false, true, false]);
  });

  test('changeCurrentProjectSet should use the solution as the current context', (done) => {
    const firstProject = getMockCurrentProject();
    const secondProject: Project = { ...getMockCurrentProject(), name: 'Second.csproj', fsPath: '/path/Second.csproj' };
    const projectSet: ProjectSet = {
      name: 'Sample.sln',
      fsPath: '/path/Sample.sln',
      projects: [firstProject, secondProject],
    };

    service.currentProject.pipe(skip(1), take(1)).subscribe((project) => {
      try {
        expect(project?.name).toBe('Sample.sln');
        expect(project?.fsPath).toBe('/path/Sample.sln');
        done();
      } catch (error) {
        done(error);
      }
    });

    service.changeCurrentProjectSet(projectSet);
  });

  test('changeCurrentSelectedPackage should emit reset current selected', (done) => {
    const selectedPackage: PackageRowModel = getMockApiPackages()[0];

    selectedPackage.versions = [];

    const observables = [service.currentSelectedPackage, service.currentSelectedPackageId];

    zip(observables)
      .pipe(skip(1), take(1))
      .subscribe((results) => {
        try {
          expect(results[0]).toBeNull();
          expect(results[1]).toBe(selectedPackage.id);
          done();
        } catch (error) {
          done(error);
        }
      });

    service.changeCurrentSelectedPackage(selectedPackage);
  });

  test('changeCurrentSelectedPackage should emit the new package when versions present', (done) => {
    const selectedPackage: PackageRowModel = getMockApiPackages()[0];

    selectedPackage.versions = [];

    service.currentSelectedPackage.pipe(skip(2)).subscribe((result) => {
      try {
        expect(result).toBe(selectedPackage);
        done();
      } catch (error) {
        done(error);
      }
    });

    service.changeCurrentSelectedPackage(selectedPackage);
  });

  test('changeCurrentSelectedPackage should emit the new package after getting versions from api', (done) => {
    const selectedPackage: PackageRowModel = getMockApiPackages()[0];
    const source: PackageSource = getMockPackageSource();

    const packageFromApi = { ...selectedPackage };
    packageFromApi.versions = [
      {
        '@id': 'versionid',
        authors: [],
        dependencyGroups: [],
        description: 'versiondesc',
        iconUrl: 'versionicon',
        id: 'vid',
        licenseUrl: 'versionLicenceUrl',
        projectUrl: 'versionProjectUrl',
        published: 'versionPublished',
        tags: [],
        version: '0.9.0',
        listed: true,
        vulnerabilities: undefined,
      },
    ];

    nugetApiServiceMock.search.mockReturnValue(of([]));

    service.queryForPackages('', false, source);

    service.currentSelectedPackage.pipe(skip(2)).subscribe((result) => {
      try {
        expect(result).toBe(selectedPackage);
        expect(result?.versions).toBe(packageFromApi.versions);
        done();
      } catch (error) {
        done(error);
      }
    });

    nugetApiServiceMock.searchByPackageIds.mockReturnValue(of([packageFromApi]));

    service.changeCurrentSelectedPackage(selectedPackage);
  });

  test('selects package details from the selected feed when IDs are shared across sources', () => {
    const firstSource: PackageSource = {
      name: 'First feed',
      url: 'https://first.example/v3/index.json',
      authorizationHeader: undefined,
    };
    const secondSource: PackageSource = {
      name: 'Second feed',
      url: 'https://second.example/v3/index.json',
      authorizationHeader: undefined,
    };
    service.changeCurrentSources([firstSource, secondSource]);
    nugetApiServiceMock.searchAll.mockReturnValue(of([]));
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(of([]));
    service.queryForPackages('', false, ALL_PACKAGE_SOURCES);

    const selectedSourceUrls: Array<string | null> = [];
    service.currentSelectedPackageSourceUrl.subscribe((sourceUrl) => selectedSourceUrls.push(sourceUrl));
    const firstCopy = { ...getMockApiPackages()[0], id: 'Shared.Package', sourceUrl: firstSource.url };
    const secondCopy = { ...getMockApiPackages()[0], id: 'Shared.Package', sourceUrl: secondSource.url };

    service.changeCurrentSelectedPackage(firstCopy);
    service.changeCurrentSelectedPackage(secondCopy);

    expect(nugetApiServiceMock.searchByPackageIds.mock.calls.map(([, , , source]) => source)).toEqual([firstSource, secondSource]);
    expect(selectedSourceUrls.slice(-2)).toEqual([firstSource.url, secondSource.url]);
  });

  test('changeCurrentSelectedPackage unsubscribes an in-flight lookup when switching packages', () => {
    const source = getMockPackageSource();
    const packageA = { ...getMockApiPackages()[0], id: 'PackageA', sourceUrl: source.url };
    const packageB = { ...getMockApiPackages()[1], id: 'PackageB', sourceUrl: source.url };
    const pendingA = new Subject<PackageRowModel[]>();
    const pendingB = new Subject<PackageRowModel[]>();
    const versionsA = [getMockCatalogEntry('PackageA', '1.0.0')];
    const versionsB = [getMockCatalogEntry('PackageB', '2.0.0')];

    nugetApiServiceMock.search.mockReturnValue(of([]));
    nugetApiServiceMock.searchByPackageIds
      .mockReturnValueOnce(pendingA)
      .mockReturnValueOnce(pendingB);
    service.queryForPackages('', false, source);

    let selectedPackage: PackageRowModel | null = null;
    let selectedId: string | null = null;
    let selectedSourceUrl: string | null = null;
    service.currentSelectedPackage.subscribe((value) => {
      selectedPackage = value;
    });
    service.currentSelectedPackageId.subscribe((value) => {
      selectedId = value;
    });
    service.currentSelectedPackageSourceUrl.subscribe((value) => {
      selectedSourceUrl = value;
    });

    service.changeCurrentSelectedPackage(packageA);
    expect(pendingA.observed).toBe(true);

    service.changeCurrentSelectedPackage(packageB);
    expect(pendingA.observed).toBe(false);
    expect(pendingB.observed).toBe(true);

    pendingA.next([{ ...packageA, versions: versionsA }]);
    pendingA.error(new Error('late error from A'));
    expect(packageA.versions).toBeUndefined();
    expect(selectedId).toBe('PackageB');
    expect(selectedSourceUrl).toBe(source.url);
    expect(selectedPackage).toBeNull();

    pendingB.next([{ ...packageB, versions: versionsB }]);
    expect(selectedPackage).toBe(packageB);
    expect(packageB.versions).toEqual(versionsB);
    expect(selectedId).toBe('PackageB');
    expect(selectedSourceUrl).toBe(source.url);
  });

  test('changeCurrentSelectedPackage clears selected id and source url when version lookup errors', () => {
    const source = getMockPackageSource();
    const packageA = { ...getMockApiPackages()[0], id: 'PackageA', sourceUrl: source.url };
    const pending = new Subject<PackageRowModel[]>();

    nugetApiServiceMock.search.mockReturnValue(of([]));
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(pending);
    service.queryForPackages('', false, source);

    let selectedId: string | null = null;
    let selectedSourceUrl: string | null = null;
    service.currentSelectedPackageId.subscribe((value) => {
      selectedId = value;
    });
    service.currentSelectedPackageSourceUrl.subscribe((value) => {
      selectedSourceUrl = value;
    });

    service.changeCurrentSelectedPackage(packageA);
    expect(selectedId).toBe('PackageA');
    expect(selectedSourceUrl).toBe(source.url);

    pending.error(new Error('lookup failed'));
    expect(selectedId).toBeNull();
    expect(selectedSourceUrl).toBeNull();
  });

  test('changeCurrentSelectedPackage passes requiredVersions for installed and transitive packages', () => {
    const source = getMockPackageSource();
    const installedPackage: PackageRowModel = {
      ...getMockApiPackages()[0],
      id: 'Installed.Pkg',
      isInstalled: true,
      installedVersion: '1.2.3-beta.1',
      sourceUrl: source.url,
    };
    const transitivePackage: PackageRowModel = {
      ...getMockApiPackages()[1],
      id: 'Transitive.Pkg',
      isInstalled: false,
      isTransitive: true,
      installedVersion: '2.0.0-rc.1',
      sourceUrl: source.url,
    };
    const uninstalledPackage: PackageRowModel = {
      ...getMockApiPackages()[2],
      id: 'Uninstalled.Pkg',
      isInstalled: false,
      isTransitive: false,
      installedVersion: '',
      sourceUrl: source.url,
    };

    nugetApiServiceMock.search.mockReturnValue(of([]));
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(of([]));
    service.queryForPackages('', false, source);

    service.changeCurrentSelectedPackage(installedPackage);
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenLastCalledWith(
      ['Installed.Pkg'],
      '',
      false,
      source,
      { 'installed.pkg': '1.2.3-beta.1' }
    );

    service.changeCurrentSelectedPackage(transitivePackage);
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenLastCalledWith(
      ['Transitive.Pkg'],
      '',
      false,
      source,
      { 'transitive.pkg': '2.0.0-rc.1' }
    );

    service.changeCurrentSelectedPackage(uninstalledPackage);
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenLastCalledWith(
      ['Uninstalled.Pkg'],
      '',
      false,
      source
    );
  });

  test('queryForPackages should set currents to null', (done) => {
    const query = 'test';
    const prerelease = false;
    const source: PackageSource = getMockPackageSource();

    nugetApiServiceMock.search.mockReturnValue(of([]));

    const observables = [service.currentSelectedPackage, service.currentSelectedPackageId, service.currentPackages];

    zip(observables)
      .pipe(skip(1))
      .subscribe((results) => {
        try {
          expect(results[0]).toBeNull();
          expect(results[1]).toBeNull();
          expect(results[2]).toBeNull();
          done();
        } catch (error) {
          done(error);
        }
      });

    service.queryForPackages(query, prerelease, source);

    expect(nugetApiServiceMock.search).toHaveBeenCalledWith(query, prerelease, source);
  });

  test('queryForPackages can preserve the current list until replacement results arrive', () => {
    const source = getMockPackageSource();
    const currentPackages = getMockApiPackages();
    const replacementSearch = new Subject<PackageRowModel[]>();
    nugetApiServiceMock.search.mockReturnValueOnce(of(currentPackages)).mockReturnValueOnce(replacementSearch);

    service.queryForPackages('', false, source);
    service.queryForPackages('updated', false, source, true);

    let emittedPackages: PackageRowModel[] | null = null;
    service.currentPackages.subscribe((packages) => {
      emittedPackages = packages;
    });
    expect(emittedPackages).toBe(currentPackages);

    const replacementPackages: PackageRowModel[] = [];
    replacementSearch.next(replacementPackages);
    expect(emittedPackages).toBe(replacementPackages);
  });

  test('queryForPackages should query all sources when All is selected', () => {
    const query = 'test';
    const prerelease = false;
    const sources = [getMockPackageSource(), { ...getMockPackageSource(), name: 'private', url: 'private.example' }];

    nugetApiServiceMock.searchAll.mockReturnValue(of([]));
    service.changeCurrentSources(sources);

    service.queryForPackages(query, prerelease, ALL_PACKAGE_SOURCES);

    expect(nugetApiServiceMock.searchAll).toHaveBeenCalledWith(query, prerelease, sources);
    expect(nugetApiServiceMock.search).not.toHaveBeenCalled();
  });

  test('queryForPackages unsubscribes an earlier pending search so a late emission cannot overwrite newer results', () => {
    const source = getMockPackageSource();
    const firstSearch = new Subject<PackageRowModel[]>();
    const secondSearch = new Subject<PackageRowModel[]>();
    const firstRows = [getMockApiPackages()[0]];
    const secondRows = [getMockApiPackages()[1]];

    nugetApiServiceMock.search
      .mockReturnValueOnce(firstSearch)
      .mockReturnValueOnce(secondSearch);

    let currentPackages: PackageRowModel[] | null = null;
    service.currentPackages.subscribe((packages) => {
      currentPackages = packages;
    });

    service.queryForPackages('first', false, source);
    expect(firstSearch.observed).toBe(true);

    service.queryForPackages('second', false, source);
    expect(firstSearch.observed).toBe(false);
    expect(secondSearch.observed).toBe(true);

    secondSearch.next(secondRows);
    expect(currentPackages).toBe(secondRows);

    firstSearch.next(firstRows);
    expect(currentPackages).toBe(secondRows);
  });

  test('queryForPackages emits an empty list when Browse search or searchAll fails', () => {
    const source = getMockPackageSource();
    const snapshots: Array<PackageRowModel[] | null> = [];
    service.changeCurrentSources([source]);
    service.currentPackages.subscribe((packages) => snapshots.push(packages));

    nugetApiServiceMock.search.mockReturnValue(throwError(() => new Error('single source failed')));
    service.queryForPackages('broken', false, source);
    expect(snapshots.slice(-2)).toEqual([null, []]);

    nugetApiServiceMock.searchAll.mockReturnValue(throwError(() => new Error('all sources failed')));
    service.queryForPackages('broken-all', false, ALL_PACKAGE_SOURCES);
    expect(snapshots.slice(-2)).toEqual([null, []]);
  });

  test.each(
    (['install', 'update', 'remove'] as const).flatMap((operation) =>
      ([
        ['Browse', Category.Browse],
        ['Installed', Category.Installed],
        ['Updates', Category.Updates],
      ] as const).map(([categoryName, category]) => [operation, categoryName, category] as const)
    )
  )('refreshes package results after %s in the %s tab using the updated project state', (operation, _categoryName, category) => {
    const source = getMockPackageSource();
    const sources = [source];
    const candidate = { ...getMockApiPackages()[0], sourceUrl: source.url };
    const makeCandidate = (): PackageRowModel => ({ ...candidate });
    const oldPackages = operation === 'install' ? [] : [{ id: 'Package1', version: '0.9.0' }];
    const newPackages = operation === 'remove'
      ? []
      : [{ id: 'Package1', version: operation === 'install' ? '0.9.0' : '1.0.0' }];
    const updateContext = (packages: typeof oldPackages): void => {
      service.changeCurrentProject({ name: 'First.csproj', fsPath: '/solution/First.csproj', packages });
    };

    nugetApiServiceMock.searchAll.mockImplementation(() => of([makeCandidate()]));
    nugetApiServiceMock.searchByPackageIdsAll.mockImplementation((packageIds: string[]) =>
      of(packageIds.includes('Package1') ? [makeCandidate()] : [])
    );
    nugetApiServiceMock.searchByPackageIds.mockImplementation(() => of([makeCandidate()]));
    service.changeCurrentSources(sources);
    updateContext(oldPackages);
    service.changeCurrentCategory(category);
    service.queryForPackages('Package1', true, ALL_PACKAGE_SOURCES);

    updateContext(newPackages);
    service.refreshCurrentPackages(true);

    const refreshedPackageSnapshots: (PackageRowModel[] | null)[] = [];
    service.currentPackages.subscribe((packages) => {
      refreshedPackageSnapshots.push(packages);
    });
    const currentPackages = refreshedPackageSnapshots.at(-1) ?? null;

    if (category === Category.Browse) {
      expect(nugetApiServiceMock.searchAll).toHaveBeenCalledTimes(2);
      expect(nugetApiServiceMock.searchAll).toHaveBeenLastCalledWith('Package1', true, sources);
      expect(currentPackages).toHaveLength(1);
      expect(currentPackages?.[0].isInstalled).toBe(operation !== 'remove');
      expect(currentPackages?.[0].installedVersion).toBe(operation === 'install' ? '0.9.0' : operation === 'update' ? '1.0.0' : '');
    } else if (category === Category.Installed) {
      const packageStateUsedForLastQuery = newPackages.length ? newPackages : oldPackages;
      const expectedQueryCount = Number(oldPackages.length > 0) + Number(newPackages.length > 0);
      expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenCalledTimes(expectedQueryCount);
      expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenLastCalledWith(
        ['Package1'],
        'Package1',
        true,
        source,
        { package1: packageStateUsedForLastQuery[0].version }
      );
      expect(nugetApiServiceMock.searchByPackageIdsAll).not.toHaveBeenCalled();
      expect(currentPackages).toHaveLength(operation === 'remove' ? 0 : 1);
    } else {
      const packageStateUsedForLastQuery = newPackages.length ? newPackages : oldPackages;
      const expectedQueryCount = Number(oldPackages.length > 0) + Number(newPackages.length > 0);
      expect(nugetApiServiceMock.searchByPackageIdsAll).toHaveBeenCalledTimes(expectedQueryCount);
      expect(nugetApiServiceMock.searchByPackageIdsAll).toHaveBeenLastCalledWith(
        ['Package1'],
        'Package1',
        true,
        sources,
        { package1: packageStateUsedForLastQuery[0].version }
      );
      if (operation === 'install') {
        expect(currentPackages).toHaveLength(1);
      } else {
        expect(currentPackages).toEqual([]);
      }
    }
  });

  test('refreshCurrentPackages does nothing before a search source is selected', () => {
    service.refreshCurrentPackages();

    expect(nugetApiServiceMock.search).not.toHaveBeenCalled();
    expect(nugetApiServiceMock.searchAll).not.toHaveBeenCalled();
    expect(nugetApiServiceMock.searchByPackageIds).not.toHaveBeenCalled();
    expect(nugetApiServiceMock.searchByPackageIdsAll).not.toHaveBeenCalled();
  });

  test('queryForPackages should stop loading when Updates search fails', () => {
    const source = getMockPackageSource();
    const currentProject = getMockCurrentProject();
    let receivedPackages: PackageRowModel[] | null | undefined;

    service.changeCurrentSources([source]);
    service.changeCurrentProject(currentProject);
    service.currentPackages.subscribe((packages) => {
      receivedPackages = packages;
    });
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(throwError(() => new Error('source unavailable')));
    service.changeCurrentCategory(Category.Updates);
    service.queryForPackages('', false, source);

    expect(receivedPackages).toEqual([]);
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenCalled();
  });

  test('Installed combines source metadata with local solution packages missing from the source', () => {
    const source = getMockPackageSource();
    const secondSource = { ...source, name: 'private', url: 'https://private.example/v3/index.json' };
    const offlineProject: Project = {
      name: 'Offline.csproj',
      fsPath: '/solution/Offline.csproj',
      packages: [{ id: 'Offline.Package', version: '1.2.3' }],
    };
    const onlineProject: Project = {
      name: 'Online.csproj',
      fsPath: '/solution/Online.csproj',
      packages: [{ id: 'Remote.Package', version: '2.3.4' }],
    };
    const remotePackage = {
      ...getMockApiPackages()[0],
      id: 'remote.package',
      version: '3.0.0',
      description: 'Metadata from a configured source',
      sourceUrl: source.url,
      versions: [getMockCatalogEntry('remote.package', '2.3.4'), getMockCatalogEntry('remote.package', '3.0.0')],
    };
    nugetApiServiceMock.searchByPackageIds.mockImplementation((_ids: string[], _query: string, _prerelease: boolean, packageSource: PackageSource) =>
      packageSource.url === source.url
        ? of([remotePackage])
        : throwError(() => new Error('private source unavailable'))
    );
    service.changeCurrentSources([source, secondSource]);
    service.changeCurrentProjectSet({
      name: 'Sample.sln',
      fsPath: '/solution/Sample.sln',
      projects: [offlineProject, onlineProject],
    });
    service.changeCurrentCategory(Category.Installed);

    const packageSnapshots: (PackageRowModel[] | null)[] = [];
    service.currentPackages.subscribe((packages) => {
      packageSnapshots.push(packages);
    });
    service.queryForPackages('', false, ALL_PACKAGE_SOURCES);
    const currentPackages = packageSnapshots.at(-1) ?? null;

    expect(currentPackages).toHaveLength(2);
    const offlinePackage = currentPackages?.find((packageRow) => packageRow.id === 'Offline.Package');
    expect(offlinePackage).toMatchObject({
      version: '1.2.3',
      installedVersion: '1.2.3',
      installedProjectPaths: ['/solution/Offline.csproj'],
      isInstalled: true,
      isOutdated: false,
      sourceUrl: '',
      description: '',
      authors: '',
      iconUrl: '',
    });
    expect(offlinePackage?.versions).toHaveLength(1);
    expect(currentPackages?.filter((packageRow) => packageRow.id.toLowerCase() === 'remote.package')).toHaveLength(1);
    expect(currentPackages?.find((packageRow) => packageRow.id.toLowerCase() === 'remote.package')).toMatchObject({
      description: 'Metadata from a configured source',
      installedVersion: '2.3.4',
      installedProjectPaths: ['/solution/Online.csproj'],
      isInstalled: true,
      isOutdated: true,
    });
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenCalledTimes(2);
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenNthCalledWith(
      1,
      ['Offline.Package', 'Remote.Package'],
      '',
      false,
      source,
      { 'offline.package': '1.2.3', 'remote.package': '2.3.4' }
    );
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenNthCalledWith(
      2,
      ['Offline.Package', 'Remote.Package'],
      '',
      false,
      secondSource,
      { 'offline.package': '1.2.3', 'remote.package': '2.3.4' }
    );

    const metadataSearchCount = nugetApiServiceMock.searchByPackageIds.mock.calls.length;
    service.changeCurrentSelectedPackage(offlinePackage ?? null);
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenCalledTimes(metadataSearchCount);
    service.uninstallPackage(offlinePackage ?? null);
    expect(vscodeServiceMock.postMessage).toHaveBeenCalledWith({
      command: 'remove-package',
      projectName: '/solution/Sample.sln',
      packageId: 'Offline.Package',
      projectPaths: ['/solution/Offline.csproj'],
    });
  });

  test('Installed queries every source in parallel and prefers exact installed-version metadata', () => {
    const firstSource = getMockPackageSource();
    const secondSource: PackageSource = { ...firstSource, name: 'second', url: 'https://second.example/v3/index.json' };
    const project: Project = {
      name: 'Sample.csproj',
      fsPath: '/solution/Sample.csproj',
      packages: [
        { id: 'Shared.Package', version: '1.0.0' },
        { id: 'Later.Package', version: '2.0.0' },
        { id: 'Unknown.Package', version: '3.0.0' },
      ],
    };
    const firstSourceResults = new Subject<PackageRowModel[]>();
    const secondSourceResults = new Subject<PackageRowModel[]>();
    nugetApiServiceMock.searchByPackageIds.mockImplementation(
      (_ids: string[], _query: string, _prerelease: boolean, packageSource: PackageSource) =>
        packageSource.url === firstSource.url ? firstSourceResults : secondSourceResults
    );
    service.changeCurrentSources([firstSource, secondSource]);
    service.changeCurrentProject(project);
    service.changeCurrentCategory(Category.Installed);

    const packageSnapshots: (PackageRowModel[] | null)[] = [];
    service.currentPackages.subscribe((packages) => packageSnapshots.push(packages));
    service.queryForPackages('', false, firstSource);

    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenCalledTimes(2);
    expect(nugetApiServiceMock.searchByPackageIds.mock.calls.map(([, , , source]) => source.url)).toEqual([
      firstSource.url,
      secondSource.url,
    ]);

    const makeRow = (id: string, source: PackageSource, latest: string, versions: string[]): PackageRowModel => ({
      ...getMockApiPackages()[0],
      id,
      version: latest,
      sourceUrl: source.url,
      versions: versions.map((version) => getMockCatalogEntry(id, version)),
    });
    firstSourceResults.next([
      makeRow('Shared.Package', firstSource, '1.5.0', ['1.0.0', '1.5.0']),
      makeRow('Later.Package', firstSource, '4.0.0', ['4.0.0']),
      makeRow('Unknown.Package', firstSource, '4.0.0', ['4.0.0']),
    ]);
    firstSourceResults.complete();
    expect(packageSnapshots.at(-1)).toBeNull();

    secondSourceResults.next([
      makeRow('Shared.Package', secondSource, '1.8.0', ['1.0.0', '1.8.0']),
      makeRow('Later.Package', secondSource, '2.5.0', ['2.0.0', '2.5.0']),
      makeRow('Unknown.Package', secondSource, '3.5.0', ['3.5.0']),
    ]);
    secondSourceResults.complete();

    const currentPackages = packageSnapshots.at(-1);
    expect(currentPackages).toHaveLength(3);
    expect(currentPackages?.find((row) => row.id === 'Shared.Package')).toMatchObject({
      version: '1.5.0',
      sourceUrl: firstSource.url,
      installedVersion: '1.0.0',
      isOutdated: true,
    });
    expect(currentPackages?.find((row) => row.id === 'Later.Package')).toMatchObject({
      version: '2.5.0',
      sourceUrl: secondSource.url,
      installedVersion: '2.0.0',
      isOutdated: true,
    });
    expect(currentPackages?.find((row) => row.id === 'Unknown.Package')).toMatchObject({
      version: '3.0.0',
      sourceUrl: '',
      installedVersion: '3.0.0',
      isOutdated: false,
    });
  });

  test('Installed falls back to filtered local package rows when the source request fails', () => {
    const source = getMockPackageSource();
    const currentProject = getMockCurrentProject();
    const packageSnapshots: (PackageRowModel[] | null)[] = [];
    service.changeCurrentSources([source]);
    service.changeCurrentProject(currentProject);
    service.changeCurrentCategory(Category.Installed);
    service.currentPackages.subscribe((packages) => {
      packageSnapshots.push(packages);
    });
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(throwError(() => new Error('source unavailable')));

    service.queryForPackages('packageid:pAcKaGe1', false, source);

    const currentPackages = packageSnapshots.at(-1) ?? null;
    expect(currentPackages).toHaveLength(1);
    expect(currentPackages?.[0]).toMatchObject({
      id: 'Package1',
      version: '0.9.0',
      installedVersion: '0.9.0',
      isInstalled: true,
      isOutdated: false,
      installedProjectPaths: [currentProject.fsPath],
    });
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenCalledWith(
      ['Package1', 'Package2'],
      'packageid:pAcKaGe1',
      false,
      source,
      { package1: '0.9.0', package2: '2.0.0' }
    );
  });

  test('Installed hides local fallback rows when only-vulnerable filtering cannot verify them', () => {
    const source = getMockPackageSource();
    service.changeCurrentSources([source]);
    service.changeCurrentProject(getMockCurrentProject());
    service.changeCurrentCategory(Category.Installed);
    service.changeShowOnlyVulnerable(true);
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(of([]));
    const packageSnapshots: (PackageRowModel[] | null)[] = [];
    service.currentPackages.subscribe((packages) => {
      packageSnapshots.push(packages);
    });

    service.queryForPackages('', false, source);

    const currentPackages = packageSnapshots.at(-1) ?? null;
    expect(currentPackages).toEqual([]);
  });

  test('queryForPackages should set current packages with installed info on browse', (done) => {
    const query = 'test';
    const prerelease = false;
    const source: PackageSource = getMockPackageSource();

    const currentProject: Project = getMockCurrentProject();

    service.changeCurrentProject(currentProject);

    const expectedPackagesFromApi: PackageRowModel[] = getMockApiPackages();

    service.currentPackages.pipe(skip(2)).subscribe((packages: PackageRowModel[] | null) => {
      try {
        expect(packages).not.toBeNull();
        expect(packages).toBe(expectedPackagesFromApi);

        const firstPackage = packages?.[0];
        expect(firstPackage?.installedVersion).toBe(currentProject.packages[0].version);
        expect(firstPackage?.isInstalled).toBe(true);
        expect(firstPackage?.isOutdated).toBe(true);
        const secondPackage = packages?.[1];
        expect(secondPackage?.installedVersion).toBe(currentProject.packages[1].version);
        expect(secondPackage?.isInstalled).toBe(true);
        expect(secondPackage?.isOutdated).toBe(false);
        const thirdPackage = packages?.[2];
        expect(thirdPackage?.installedVersion).toBe('');
        expect(thirdPackage?.isInstalled).toBe(false);
        expect(thirdPackage?.isOutdated).toBe(false);

        expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenCalledTimes(0);
        done();
      } catch (error) {
        done(error);
      }
    });

    nugetApiServiceMock.search.mockReturnValue(of(expectedPackagesFromApi));

    service.queryForPackages(query, prerelease, source);
  });

  test('loads installed-version warning metadata for installed Browse rows', (done) => {
    const source = getMockPackageSource();
    const currentProject = getMockCurrentProject();
    const browseRows = getMockApiPackages();
    browseRows[0].sourceUrl = source.url;
    const installedVersion = {
      '@id': '',
      id: 'Package1',
      version: '0.9.0',
      description: '',
      authors: '',
      iconUrl: '',
      licenseUrl: '',
      projectUrl: '',
      tags: '',
      dependencyGroups: undefined,
      published: '',
      vulnerabilities: [{ advisoryUrl: 'https://example.test/advisory', severity: '3' }],
    };
    const detailRow = { ...browseRows[0], versions: [installedVersion] };
    service.changeCurrentProject(currentProject);
    nugetApiServiceMock.search.mockReturnValue(of(browseRows));
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(of([detailRow]));

    service.currentPackages.pipe(skip(2)).subscribe((packages) => {
      try {
        expect(packages?.[0].installedVersionMetadata).toBe(installedVersion);
        expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenCalledWith(
          ['Package1'],
          '',
          false,
          source,
          { package1: '0.9.0' }
        );
        done();
      } catch (error) {
        done(error);
      }
    });

    service.queryForPackages('', false, source);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  test.each<any>([
    [Category.Installed, 2],
    [Category.Updates, 1],
  ])(
    'queryForPackages should set current packages with installed info and filter results for category: %p',
    (category: Category, expectedResultCount: number, done: jest.DoneCallback) => {
      const query = 'Package';
      const prerelease = true;
      const source: PackageSource = getMockPackageSource();

      const currentProject: Project = getMockCurrentProject();

      service.changeCurrentProject(currentProject);

      service.changeCurrentCategory(category);

      const expectedPackagesFromApi: PackageRowModel[] = getMockApiPackages().slice(0, 2);
      expectedPackagesFromApi[0].versions = [
        getMockCatalogEntry('Package1', '0.9.0'),
        getMockCatalogEntry('Package1', '1.0.0'),
      ];
      expectedPackagesFromApi[1].versions = [getMockCatalogEntry('Package2', '2.0.0')];

      service.currentPackages.pipe(skip(2)).subscribe((packages: PackageRowModel[] | null) => {
        try {
          expect(packages).not.toBeNull();
          expect(packages?.length).toBe(expectedResultCount);

          const firstPackage = packages?.[0];
          expect(firstPackage?.installedVersion).toBe(currentProject.packages[0].version);
          expect(firstPackage?.isInstalled).toBe(true);
          expect(firstPackage?.isOutdated).toBe(true);

          if (category === Category.Installed) {
            const secondPackage = packages?.[1];
            expect(secondPackage?.installedVersion).toBe(currentProject.packages[1].version);
            expect(secondPackage?.isInstalled).toBe(true);
            expect(secondPackage?.isOutdated).toBe(false);
          }

          expect(nugetApiServiceMock.search).toHaveBeenCalledTimes(0);
          done();
        } catch (error) {
          done(error);
        }
      });

      nugetApiServiceMock.searchByPackageIds.mockReturnValue(of(expectedPackagesFromApi));

      service.queryForPackages(query, prerelease, source);
    }
  );

  test('queryForPackages should filter Installed packages by vulnerabilities in the installed version', () => {
    const currentProject = getMockCurrentProject();
    const packages = getMockApiPackages().slice(0, 2);
    const package1Installed = {
      '@id': 'package1-installed',
      authors: [],
      dependencyGroups: [],
      description: 'description',
      iconUrl: 'iconUrl',
      id: 'Package1',
      licenseUrl: '',
      projectUrl: '',
      published: '',
      tags: [],
      version: '0.9.0',
      listed: true,
      vulnerabilities: [{ advisoryUrl: 'https://example.com/advisory', severity: '3' }],
    };
    packages[0].versions = [package1Installed, { ...package1Installed, version: '1.0.0', vulnerabilities: undefined }];
    const package2Installed = { ...package1Installed, '@id': 'package2-installed', id: 'Package2', version: '2.0.0', vulnerabilities: undefined };
    packages[1].versions = [package2Installed, { ...package2Installed, version: '3.0.0', vulnerabilities: package1Installed.vulnerabilities }];

    service.changeCurrentProject(currentProject);
    service.changeCurrentCategory(Category.Installed);
    service.changeShowOnlyVulnerable(true);
    nugetApiServiceMock.searchByPackageIds.mockReturnValue(of(packages));
    let receivedPackageIds: string[] = [];
    service.currentPackages.subscribe((currentPackages) => {
      receivedPackageIds = currentPackages?.map((packageRow) => packageRow.id) ?? [];
    });

    service.queryForPackages('', false, getMockPackageSource());

    expect(receivedPackageIds).toEqual(['Package1']);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  test.each<any>([
    [undefined, '1.0.0'],
    ['0.8.0', '0.8.0'],
  ])('installPackage should call postMessage with correct version', (callingVersion: string, expectedVersion: string) => {
    const packageToInstall = getMockApiPackages()[0];

    const currentProject = getMockCurrentProject();

    service.changeCurrentProject(currentProject);

    vscodeServiceMock.postMessage.mockClear();

    service.installPackage(packageToInstall, callingVersion);

    expect(vscodeServiceMock.postMessage).toHaveBeenCalledTimes(1);
    expect(vscodeServiceMock.postMessage).toHaveBeenCalledWith({
      command: 'add-package',
      projectName: currentProject.fsPath,
      packageId: packageToInstall.id,
      packageVersion: expectedVersion,
      packageSourceUrl: packageToInstall.sourceUrl,
      operation: 'install',
    });
  });

  test('uninstallPackage should call postMessage with correct package id', () => {
    const packageToUninstall = getMockApiPackages()[0];

    const currentProject = getMockCurrentProject();

    service.changeCurrentProject(currentProject);

    vscodeServiceMock.postMessage.mockClear();

    service.uninstallPackage(packageToUninstall);

    expect(vscodeServiceMock.postMessage).toHaveBeenCalledTimes(1);
    expect(vscodeServiceMock.postMessage).toHaveBeenCalledWith({
      command: 'remove-package',
      projectName: currentProject.fsPath,
      packageId: packageToUninstall.id,
    });
  });

  test('installPackage and installPackages throw when currentProject is null', () => {
    const packageToInstall = getMockApiPackages()[0];

    expect(() => service.installPackage(packageToInstall)).toThrow('Current project cannot be undefined');
    expect(() => service.installPackages([packageToInstall])).toThrow('Current project cannot be undefined');
  });

  test('installPackage targets only selected solution projects missing the requested version', () => {
    const apiPath = '/solution/Api.csproj';
    const domainPath = '/solution/Domain.csproj';
    const workerPath = '/solution/Worker.csproj';
    service.changeCurrentProjectSet({
      name: 'Sample.sln',
      fsPath: '/solution/Sample.sln',
      projects: [
        { name: 'Api.csproj', fsPath: apiPath, packages: [{ id: 'Package1', version: '1.0.0' }] },
        { name: 'Domain.csproj', fsPath: domainPath, packages: [] },
        { name: 'Worker.csproj', fsPath: workerPath, packages: [{ id: 'Package1', version: '1.0.0' }] },
      ],
    });
    service.setSelectedProjectPaths([apiPath, domainPath, workerPath]);
    const packageToInstall = { ...getMockApiPackages()[0], version: '1.0.0', installedVersion: '1.0.0', isInstalled: true };
    vscodeServiceMock.postMessage.mockClear();

    service.installPackage(packageToInstall, '1.0.0', 'install');

    expect(vscodeServiceMock.postMessage).toHaveBeenCalledWith({
      command: 'add-package',
      projectName: '/solution/Sample.sln',
      packageId: 'Package1',
      packageVersion: '1.0.0',
      packageSourceUrl: packageToInstall.sourceUrl,
      projectPaths: [domainPath],
      operation: 'install',
    });

    vscodeServiceMock.postMessage.mockClear();
    service.installPackage(packageToInstall, '2.0.0', 'update');

    expect(vscodeServiceMock.postMessage).toHaveBeenCalledWith({
      command: 'add-package',
      projectName: '/solution/Sample.sln',
      packageId: 'Package1',
      packageVersion: '2.0.0',
      packageSourceUrl: packageToInstall.sourceUrl,
      projectPaths: [apiPath, domainPath, workerPath],
      operation: 'update',
    });
  });

  test('installPackages should target only projects where each package is installed', () => {
    const firstProjectPath = '/solution/First.csproj';
    const secondProjectPath = '/solution/Second.csproj';
    const thirdProjectPath = '/solution/Third.csproj';
    const firstProject: Project = {
      name: 'First.csproj',
      fsPath: firstProjectPath,
      packages: [{ id: 'Package1', version: '0.9.0' }],
    };
    const secondProject: Project = {
      name: 'Second.csproj',
      fsPath: secondProjectPath,
      packages: [{ id: 'Package2', version: '1.9.0' }],
    };
    const thirdProject: Project = {
      name: 'Third.csproj',
      fsPath: thirdProjectPath,
      packages: [{ id: 'Package1', version: '0.8.0' }],
    };
    service.changeCurrentProjectSet({
      name: 'Sample.sln',
      fsPath: '/solution/Sample.sln',
      projects: [firstProject, secondProject, thirdProject],
    });
    service.setSelectedProjectPaths([firstProjectPath, secondProjectPath, thirdProjectPath]);

    const package1 = { ...getMockApiPackages()[0], isOutdated: true, installedProjectPaths: [firstProjectPath, thirdProjectPath] };
    const package2 = { ...getMockApiPackages()[1], isOutdated: true, installedProjectPaths: [secondProjectPath] };
    service.installPackages([package1, package2]);

    expect(vscodeServiceMock.postMessage).toHaveBeenCalledWith({
      command: 'add-packages',
      packages: [
        {
          command: 'add-package',
          projectName: '/solution/Sample.sln',
          packageId: 'Package1',
          packageVersion: package1.version,
          packageSourceUrl: package1.sourceUrl,
          projectPaths: [firstProjectPath, thirdProjectPath],
          operation: 'update',
        },
        {
          command: 'add-package',
          projectName: '/solution/Sample.sln',
          packageId: 'Package2',
          packageVersion: package2.version,
          packageSourceUrl: package2.sourceUrl,
          projectPaths: [secondProjectPath],
          operation: 'update',
        },
      ],
    });
    expect(vscodeServiceMock.postMessages).not.toHaveBeenCalled();
  });

  test('installPackages should not send messages for an empty selection', () => {
    service.installPackages([]);

    expect(vscodeServiceMock.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ command: 'add-packages' }));
  });

  test('Installed only queries transitive packages when showTransitive is enabled and deduplicates top-level packages in solution mode', () => {
    const source = getMockPackageSource();
    const apiProject: Project = {
      name: 'Api.csproj',
      fsPath: '/sln/Api.csproj',
      packages: [{ id: 'Top.Package', version: '1.0.0' }],
      transitivePackages: [{ id: 'Transitive.Package', version: '2.0.0' }],
    };
    const workerProject: Project = {
      name: 'Worker.csproj',
      fsPath: '/sln/Worker.csproj',
      packages: [],
      transitivePackages: [
        { id: 'Top.Package', version: '1.0.0' },
        { id: 'Transitive.Package', version: '2.1.0' },
      ],
    };
    const topRow: PackageRowModel = {
      ...getMockApiPackages()[0],
      id: 'Top.Package',
      version: '1.2.0',
      sourceUrl: source.url,
      versions: [getMockCatalogEntry('Top.Package', '1.2.0'), getMockCatalogEntry('Top.Package', '1.0.0')],
    };
    const vulnerableTransitiveVersion: CatalogEntry = {
      ...getMockCatalogEntry('Transitive.Package', '2.1.0'),
      vulnerabilities: [{ advisoryUrl: 'https://example.test/advisory', severity: '3' }],
    };
    const transitiveRow: PackageRowModel = {
      ...getMockApiPackages()[1],
      id: 'Transitive.Package',
      version: '3.0.0',
      sourceUrl: source.url,
      versions: [getMockCatalogEntry('Transitive.Package', '3.0.0'), vulnerableTransitiveVersion],
    };

    nugetApiServiceMock.searchByPackageIds.mockImplementation((ids: string[]) =>
      of(ids.includes('Transitive.Package') ? [topRow, transitiveRow] : [topRow])
    );

    service.changeCurrentSources([source]);
    service.changeCurrentProjectSet({
      name: 'Sample.sln',
      fsPath: '/sln/Sample.sln',
      projects: [apiProject, workerProject],
    });
    service.changeCurrentCategory(Category.Installed);

    const snapshots: (PackageRowModel[] | null)[] = [];
    service.currentPackages.subscribe((rows) => snapshots.push(rows));

    service.queryForPackages('', false, source);
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenLastCalledWith(
      ['Top.Package'],
      '',
      false,
      source,
      { 'top.package': '1.0.0' }
    );
    expect(snapshots.at(-1)).toHaveLength(1);
    expect(snapshots.at(-1)?.[0]).toMatchObject({ id: 'Top.Package', isInstalled: true, isTransitive: false });

    service.changeShowTransitive(true);
    service.queryForPackages('', false, source);
    expect(nugetApiServiceMock.searchByPackageIds).toHaveBeenLastCalledWith(
      ['Top.Package', 'Transitive.Package'],
      '',
      false,
      source,
      { 'top.package': '1.0.0', 'transitive.package': '2.1.0' }
    );
    const withTransitive = snapshots.at(-1) ?? [];
    expect(withTransitive).toHaveLength(2);
    expect(withTransitive.find((row) => row.id === 'Transitive.Package')).toMatchObject({
      isInstalled: false,
      isTransitive: true,
      isOutdated: false,
      installedVersion: '2.1.0',
      installedProjectPaths: [],
      installedVersionMetadata: vulnerableTransitiveVersion,
    });

    service.changeShowOnlyVulnerable(true);
    service.queryForPackages('', false, source);
    expect(snapshots.at(-1)?.map((row) => row.id)).toEqual(['Transitive.Package']);
  });

  function getMockCatalogEntry(id: string, version: string): CatalogEntry {
    return {
      '@id': '',
      id,
      version,
      description: '',
      authors: '',
      iconUrl: '',
      licenseUrl: '',
      projectUrl: '',
      tags: '',
      dependencyGroups: undefined,
      published: '',
      listed: true,
      vulnerabilities: undefined,
    };
  }

  function getMockApiPackages(): PackageRowModel[] {
    return [
      {
        authors: [],
        description: 'description',
        iconUrl: 'iconUrl',
        id: 'Package1',
        installedVersion: '',
        isInstalled: false,
        isOutdated: false,
        sourceUrl: 'sourceUrl',
        verified: false,
        version: '1.0.0',
        versions: undefined,
      },
      {
        authors: [],
        description: 'description',
        iconUrl: 'iconUrl',
        id: 'Package2',
        installedVersion: '',
        isInstalled: false,
        isOutdated: false,
        sourceUrl: 'sourceUrl',
        verified: false,
        version: '2.0.0',
        versions: undefined,
      },
      {
        authors: [],
        description: 'description',
        iconUrl: 'iconUrl',
        id: 'Package3',
        installedVersion: '',
        isInstalled: false,
        isOutdated: false,
        sourceUrl: 'sourceUrl',
        verified: false,
        version: '3.0.0',
        versions: undefined,
      },
    ];
  }

  function getMockCurrentProject(): Project {
    return {
      name: 'TestProject',
      fsPath: '/path/on/disk',
      packages: [
        {
          id: 'Package1',
          version: '0.9.0',
        },
        {
          id: 'Package2',
          version: '2.0.0',
        },
      ],
    };
  }

  function getMockPackageSource(): PackageSource {
    return {
      name: 'nuget.org',
      url: 'www.nuget.org',
      authorizationHeader: undefined,
    };
  }
});
