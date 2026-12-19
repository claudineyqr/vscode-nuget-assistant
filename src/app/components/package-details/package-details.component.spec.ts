import { TestBed } from '@angular/core/testing';
import { FaIconLibrary } from '@fortawesome/angular-fontawesome';
import { fas } from '@fortawesome/free-solid-svg-icons';
import { BehaviorSubject, of } from 'rxjs';
import { PackageRowModel } from '../../models/package-row-model';
import { CatalogEntry } from '../../models/package-meta';
import { Category } from '../../models/category';
import { PackageManagerService } from '../../services/package-manager.service';
import { PackageDetailsComponent } from './package-details.component';

describe('PackageDetailsComponent', () => {
  it('installs the chosen version and uses update for an installed package', () => {
    const packageManagerMock = { installPackage: jest.fn(), uninstallPackage: jest.fn() };
    const component = new PackageDetailsComponent(packageManagerMock as unknown as PackageManagerService, 'en-US');
    const version = createVersion('2.0.0');
    component.package = {
      id: 'Example.Package', version: '2.0.0', description: '', authors: '', iconUrl: '', verified: false,
      installedVersion: '', isInstalled: false, isOutdated: false, sourceUrl: '', versions: [version],
    };
    component.selectedVersion.setValue(version);

    component.install();

    expect(packageManagerMock.installPackage).toHaveBeenCalledWith(component.package, '2.0.0', 'install');

    component.package.isInstalled = true;
    component.install();

    expect(packageManagerMock.installPackage).toHaveBeenLastCalledWith(component.package, '2.0.0', 'update');
  });

  it('uninstalls the selected package and formats valid dates while hiding invalid dates', () => {
    const packageManagerMock = { installPackage: jest.fn(), uninstallPackage: jest.fn() };
    const component = new PackageDetailsComponent(packageManagerMock as unknown as PackageManagerService, 'en-US');
    const selectedPackage = {
      id: 'Example.Package', version: '1.0.0', description: '', authors: '', iconUrl: '', verified: false,
      installedVersion: '1.0.0', isInstalled: true, isOutdated: false, sourceUrl: '',
    } as PackageRowModel;
    component.package = selectedPackage;

    component.uninstall();

    expect(packageManagerMock.uninstallPackage).toHaveBeenCalledWith(selectedPackage);
    expect(component.formatNumericDate('not a date')).toBe('');
    expect(component.formatNumericDate('2024-01-02T00:00:00.000Z')).not.toBe('');
  });

  it('shows the deprecation notice without an icon beside the install button', async () => {
    const deprecatedVersion = createVersion('1.0.0', { reasons: ['Legacy'], message: 'Use the newer package.' }, 'https://www.nuget.org/packages/Example.Package/license');
    deprecatedVersion.vulnerabilities = [{ advisoryUrl: 'https://example.test/advisory', severity: '3' }];
    const regularVersion = createVersion('2.0.0', undefined, 'https://licenses.example.test/Example.Package');
    regularVersion.vulnerabilities = [];
    const selectedPackage: PackageRowModel = {
      id: 'Example.Package',
      version: '2.0.0',
      description: 'Package description',
      authors: 'Example',
      iconUrl: '',
      verified: false,
      installedVersion: '',
      isInstalled: false,
      isOutdated: false,
      sourceUrl: 'https://packages.example.test/v3/index.json',
      versions: [deprecatedVersion, regularVersion],
    };
    const packageManagerMock = {
      currentSelectedPackage: new BehaviorSubject<PackageRowModel | null>(selectedPackage),
      currentSelectedPackageId: new BehaviorSubject<string | null>(selectedPackage.id),
      currentProjects: of([]),
      selectedProjectPaths: of([]),
      currentCategory: of(Category.Browse),
      prepareProjectSelection: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [PackageDetailsComponent],
      providers: [{ provide: PackageManagerService, useValue: packageManagerMock }],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    const fixture = TestBed.createComponent(PackageDetailsComponent);

    fixture.detectChanges();

    const versionTrigger = fixture.nativeElement.querySelector('#package-version') as HTMLButtonElement;
    versionTrigger.click();
    fixture.detectChanges();

    const versionOptions = Array.from(fixture.nativeElement.querySelectorAll('#package-version-listbox .version-dropdown-option') as NodeListOf<HTMLButtonElement>);
    expect(versionOptions.map((option) => option.textContent?.trim())).toEqual(['1.0.0 (Vulnerable)', '2.0.0']);
    expect(fixture.nativeElement.querySelector('.version-container [title="Deprecated package"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Use the newer package.');
    expect(fixture.nativeElement.querySelector('a[href$="/packages/Example.Package/1.0.0/ReportAbuse"]')).not.toBeNull();

    fixture.componentInstance.selectedVersion.setValue(regularVersion);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.version-container [title="Deprecated package"]')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Use the newer package.');
    expect(fixture.nativeElement.querySelector('a[href$="/packages/Example.Package/2.0.0/ReportAbuse"]')).toBeNull();
  });

  it('selects the installed version by default in the Installed category', async () => {
    const installedVersion = createVersion('1.0.0', { reasons: ['Legacy'], message: 'Installed version is deprecated.' });
    installedVersion.vulnerabilities = [{ advisoryUrl: 'https://example.test/advisory', severity: '3' }];
    const latestVersion = createVersion('2.0.0');
    const selectedPackage: PackageRowModel = {
      id: 'Example.Package',
      version: '2.0.0',
      description: 'Package description',
      authors: 'Example',
      iconUrl: '',
      verified: false,
      installedVersion: '1.0.0',
      isInstalled: true,
      isOutdated: true,
      sourceUrl: 'https://packages.example.test/v3/index.json',
      versions: [latestVersion, installedVersion],
    };
    const packageManagerMock = {
      currentSelectedPackage: new BehaviorSubject<PackageRowModel | null>(selectedPackage),
      currentSelectedPackageId: new BehaviorSubject<string | null>(selectedPackage.id),
      currentProjects: of([]),
      selectedProjectPaths: of([]),
      currentCategory: of(Category.Installed),
      prepareProjectSelection: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [PackageDetailsComponent],
      providers: [{ provide: PackageManagerService, useValue: packageManagerMock }],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    const fixture = TestBed.createComponent(PackageDetailsComponent);

    fixture.detectChanges();

    expect(fixture.componentInstance.selectedVersionObject?.version).toBe('1.0.0');
    expect(fixture.nativeElement.textContent).toContain('Installed version is deprecated.');
    expect(fixture.nativeElement.querySelector('app-package-details-vulnerabilities')).not.toBeNull();
  });

  it('enables the install action in solution mode when selecting a project that does not have the selected version', async () => {
    const installedVersion = createVersion('1.0.0');
    const latestVersion = createVersion('2.0.0');
    const selectedPackage: PackageRowModel = {
      id: 'Hangfire.InMemory',
      version: '2.0.0',
      description: 'In-memory job storage',
      authors: 'Example',
      iconUrl: '',
      verified: false,
      installedVersion: '1.0.0',
      installedProjectPaths: ['/sln/Api.csproj', '/sln/Worker.csproj'],
      isInstalled: true,
      isOutdated: true,
      sourceUrl: 'https://packages.example.test/v3/index.json',
      versions: [latestVersion, installedVersion],
    };
    const projects = [
      { name: 'Api.csproj', fsPath: '/sln/Api.csproj', packages: [{ id: 'Hangfire.InMemory', version: '1.0.0' }] },
      { name: 'Domain.csproj', fsPath: '/sln/Domain.csproj', packages: [] },
      { name: 'Worker.csproj', fsPath: '/sln/Worker.csproj', packages: [{ id: 'Hangfire.InMemory', version: '1.0.0' }] },
    ];
    const selectedProjectPaths = new BehaviorSubject<string[]>(['/sln/Api.csproj', '/sln/Worker.csproj']);
    const packageManagerMock = {
      currentSelectedPackage: new BehaviorSubject<PackageRowModel | null>(selectedPackage),
      currentSelectedPackageId: new BehaviorSubject<string | null>(selectedPackage.id),
      currentProjects: new BehaviorSubject(projects),
      selectedProjectPaths,
      currentCategory: of(Category.Installed),
      prepareProjectSelection: jest.fn(),
      installPackage: jest.fn(),
      setSelectedProjectPaths: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [PackageDetailsComponent],
      providers: [{ provide: PackageManagerService, useValue: packageManagerMock }],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    const fixture = TestBed.createComponent(PackageDetailsComponent);

    fixture.detectChanges();

    const getActionButton = (): HTMLButtonElement =>
      fixture.nativeElement.querySelector('.version-selection button.bg-vscode-accent') as HTMLButtonElement;

    expect(getActionButton().disabled).toBe(true);
    expect(getActionButton().textContent?.trim()).toBe('Update');

    selectedProjectPaths.next(['/sln/Api.csproj', '/sln/Domain.csproj', '/sln/Worker.csproj']);
    fixture.detectChanges();

    expect(getActionButton().disabled).toBe(false);
    expect(getActionButton().textContent?.trim()).toBe('Install');

    getActionButton().click();
    expect(packageManagerMock.installPackage).toHaveBeenCalledWith(selectedPackage, '1.0.0', 'install');

    fixture.componentInstance.selectedVersion.setValue(latestVersion);
    fixture.detectChanges();

    expect(getActionButton().disabled).toBe(false);
    expect(getActionButton().textContent?.trim()).toBe('Update');

    selectedProjectPaths.next([]);
    fixture.detectChanges();

    expect(getActionButton().disabled).toBe(true);
  });

  it('shows Installed version without Uninstall and enables Install to promote a transitive package', async () => {
    const resolvedVersion = createVersion('1.0.0');
    const latestVersion = createVersion('2.0.0');
    const transitivePackage: PackageRowModel = {
      id: 'Transitive.Package',
      version: '2.0.0',
      description: 'Transitive dependency',
      authors: 'Example',
      iconUrl: '',
      verified: false,
      installedVersion: '1.0.0',
      isInstalled: false,
      isOutdated: false,
      isTransitive: true,
      sourceUrl: 'https://packages.example.test/v3/index.json',
      versions: [latestVersion, resolvedVersion],
    };
    const packageManagerMock = {
      currentSelectedPackage: new BehaviorSubject<PackageRowModel | null>(transitivePackage),
      currentSelectedPackageId: new BehaviorSubject<string | null>(transitivePackage.id),
      currentProjects: of([]),
      selectedProjectPaths: of([]),
      currentCategory: of(Category.Installed),
      prepareProjectSelection: jest.fn(),
      installPackage: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [PackageDetailsComponent],
      providers: [{ provide: PackageManagerService, useValue: packageManagerMock }],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    const fixture = TestBed.createComponent(PackageDetailsComponent);

    fixture.detectChanges();

    expect(fixture.componentInstance.selectedVersionObject?.version).toBe('1.0.0');
    expect(fixture.nativeElement.querySelector('.installed-version-display')?.textContent?.trim()).toBe('1.0.0');
    expect(fixture.nativeElement.textContent).not.toContain('Uninstall');

    const actionButton = fixture.nativeElement.querySelector('.version-selection button.bg-vscode-accent') as HTMLButtonElement;
    expect(actionButton.disabled).toBe(false);
    expect(actionButton.textContent?.trim()).toBe('Install');

    actionButton.click();
    expect(packageManagerMock.installPackage).toHaveBeenCalledWith(transitivePackage, '1.0.0', 'install');
  });

  it('disables the Install button for a transitive package without a sourceUrl', async () => {
    const resolvedVersion = createVersion('1.0.0');
    const transitivePackage: PackageRowModel = {
      id: 'Transitive.NoSource',
      version: '1.0.0',
      description: 'Transitive dependency without feed source',
      authors: 'Example',
      iconUrl: '',
      verified: false,
      installedVersion: '1.0.0',
      isInstalled: false,
      isOutdated: false,
      isTransitive: true,
      sourceUrl: '',
      versions: [resolvedVersion],
    };
    const packageManagerMock = {
      currentSelectedPackage: new BehaviorSubject<PackageRowModel | null>(transitivePackage),
      currentSelectedPackageId: new BehaviorSubject<string | null>(transitivePackage.id),
      currentProjects: of([]),
      selectedProjectPaths: of([]),
      currentCategory: of(Category.Installed),
      prepareProjectSelection: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [PackageDetailsComponent],
      providers: [{ provide: PackageManagerService, useValue: packageManagerMock }],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    const fixture = TestBed.createComponent(PackageDetailsComponent);

    fixture.detectChanges();

    expect(fixture.componentInstance.isInstallDisabled).toBe(true);
    const actionButton = fixture.nativeElement.querySelector('.version-selection button.bg-vscode-accent') as HTMLButtonElement;
    expect(actionButton.disabled).toBe(true);
  });

  it('tracks isLoading while waiting for selected package details and clears it when data arrives or selection clears', async () => {
    const currentSelectedPackage = new BehaviorSubject<PackageRowModel | null>(null);
    const currentSelectedPackageId = new BehaviorSubject<string | null>(null);
    const packageManagerMock = {
      currentSelectedPackage,
      currentSelectedPackageId,
      currentProjects: of([]),
      selectedProjectPaths: of([]),
      currentCategory: of(Category.Browse),
      prepareProjectSelection: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [PackageDetailsComponent],
      providers: [{ provide: PackageManagerService, useValue: packageManagerMock }],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    const fixture = TestBed.createComponent(PackageDetailsComponent);
    fixture.detectChanges();

    expect(fixture.componentInstance.isLoading).toBe(false);
    expect(fixture.nativeElement.querySelector('app-loading-spinner')).toBeNull();

    currentSelectedPackageId.next('Example.Package');
    fixture.detectChanges();
    expect(fixture.componentInstance.isLoading).toBe(true);
    expect(fixture.nativeElement.querySelector('app-loading-spinner')).not.toBeNull();

    currentSelectedPackage.next({
      id: 'Example.Package',
      version: '1.0.0',
      description: '',
      authors: '',
      iconUrl: '',
      verified: false,
      installedVersion: '',
      isInstalled: false,
      isOutdated: false,
      sourceUrl: 'https://packages.example.test/v3/index.json',
      versions: [createVersion('1.0.0')],
    });
    fixture.detectChanges();
    expect(fixture.componentInstance.isLoading).toBe(false);
    expect(fixture.nativeElement.querySelector('app-loading-spinner')).toBeNull();

    currentSelectedPackage.next(null);
    fixture.detectChanges();
    expect(fixture.componentInstance.isLoading).toBe(true);

    currentSelectedPackageId.next(null);
    fixture.detectChanges();
    expect(fixture.componentInstance.isLoading).toBe(false);
  });

  it('disables Update in single-project mode when selected version matches installedVersion and re-enables for another version', async () => {
    const installedVersion = createVersion('1.0.0');
    const latestVersion = createVersion('2.0.0');
    const selectedPackage: PackageRowModel = {
      id: 'Example.Package',
      version: '2.0.0',
      description: 'Single project package',
      authors: 'Example',
      iconUrl: '',
      verified: false,
      installedVersion: '1.0.0',
      isInstalled: true,
      isOutdated: true,
      sourceUrl: 'https://packages.example.test/v3/index.json',
      versions: [latestVersion, installedVersion],
    };
    const packageManagerMock = {
      currentSelectedPackage: new BehaviorSubject<PackageRowModel | null>(selectedPackage),
      currentSelectedPackageId: new BehaviorSubject<string | null>(selectedPackage.id),
      currentProjects: of([{ name: 'App.csproj', fsPath: '/app/App.csproj', packages: [{ id: 'Example.Package', version: '1.0.0' }] }]),
      selectedProjectPaths: of([]),
      currentCategory: of(Category.Installed),
      prepareProjectSelection: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [PackageDetailsComponent],
      providers: [{ provide: PackageManagerService, useValue: packageManagerMock }],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    const fixture = TestBed.createComponent(PackageDetailsComponent);
    fixture.detectChanges();

    const getActionButton = (): HTMLButtonElement =>
      fixture.nativeElement.querySelector('.version-selection button.bg-vscode-accent') as HTMLButtonElement;

    expect(fixture.componentInstance.selectedVersionObject?.version).toBe('1.0.0');
    expect(getActionButton().textContent?.trim()).toBe('Update');
    expect(getActionButton().disabled).toBe(true);

    fixture.componentInstance.selectedVersion.setValue(latestVersion);
    fixture.detectChanges();

    expect(getActionButton().textContent?.trim()).toBe('Update');
    expect(getActionButton().disabled).toBe(false);
  });
});

function createVersion(version: string, deprecation?: CatalogEntry['deprecation'], licenseUrl = ''): CatalogEntry {
  return {
    '@id': '',
    id: 'Example.Package',
    version,
    description: 'Package description',
    authors: 'Example',
    iconUrl: '',
    licenseUrl,
    projectUrl: '',
    tags: '',
    dependencyGroups: undefined,
    published: '',
    vulnerabilities: undefined,
    deprecation,
  };
}
