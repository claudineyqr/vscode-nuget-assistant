import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FaIconLibrary } from '@fortawesome/angular-fontawesome';
import { fas } from '@fortawesome/free-solid-svg-icons';
import { PackageRowComponent } from './package-row.component';
import { PackageManagerService } from '../../services/package-manager.service';
import { PackageRowModel } from '../../models/package-row-model';

describe('PackageRowComponent', () => {
  const packageManager = {
    changeCurrentSelectedPackage: jest.fn(),
    installPackage: jest.fn(),
    uninstallPackage: jest.fn(),
  };
  let component: PackageRowComponent;

  beforeEach(() => {
    packageManager.changeCurrentSelectedPackage.mockClear();
    packageManager.installPackage.mockClear();
    packageManager.uninstallPackage.mockClear();
    component = new PackageRowComponent(packageManager as unknown as PackageManagerService);
  });

  it('selects the package when the native row button is activated', () => {
    const packageRow = { id: 'Example.Package' } as PackageRowModel;
    component.package = packageRow;

    component.click();

    expect(packageManager.changeCurrentSelectedPackage).toHaveBeenCalledWith(packageRow);
  });

  it('emits checkbox changes and stops action clicks from selecting the row', () => {
    const packageRow = { id: 'Example.Package' } as PackageRowModel;
    component.package = packageRow;
    const emitSelection = jest.spyOn(component.changeSelect, 'emit');
    const clickEvent = { stopPropagation: jest.fn() } as unknown as MouseEvent;

    component.select({ target: { checked: true } } as unknown as Event);
    component.install(clickEvent);
    component.uninstall(clickEvent);
    component.update(clickEvent);

    expect(emitSelection).toHaveBeenCalledWith(true);
    expect(clickEvent.stopPropagation).toHaveBeenCalledTimes(3);
    expect(packageManager.installPackage).toHaveBeenNthCalledWith(1, packageRow, undefined, 'install');
    expect(packageManager.uninstallPackage).toHaveBeenCalledWith(packageRow);
    expect(packageManager.installPackage).toHaveBeenNthCalledWith(2, packageRow, undefined, 'update');
  });

});

describe('PackageRowComponent warning indicator', () => {
  let fixture: ComponentFixture<PackageRowComponent>;
  const warningPackageManager = {
    changeCurrentSelectedPackage: jest.fn(),
    installPackage: jest.fn(),
    uninstallPackage: jest.fn(),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PackageRowComponent],
      providers: [{ provide: PackageManagerService, useValue: warningPackageManager }],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    fixture = TestBed.createComponent(PackageRowComponent);
  });

  it.each([
    [{ deprecation: { reasons: ['Legacy'] } }, 'Deprecated package'],
    [{ vulnerabilities: [{ advisoryUrl: 'https://example.test/advisory', severity: '2' }] }, 'This package has vulnerabilities'],
    [
      {
        deprecation: { reasons: ['Legacy'] },
        vulnerabilities: [{ advisoryUrl: 'https://example.test/advisory', severity: '2' }],
      },
      'Deprecated package; This package has vulnerabilities',
    ],
  ])('shows a warning icon with the title for package metadata %p', (metadata, expectedTitle) => {
    fixture.componentInstance.package = createPackageRow(metadata);
    fixture.detectChanges();

    const warningIcon = fixture.nativeElement.querySelector('fa-icon[title]') as HTMLElement | null;
    expect(warningIcon).not.toBeNull();
    expect(warningIcon?.getAttribute('title')).toBe(expectedTitle);
    expect(fixture.nativeElement.textContent).toContain('2.0.0');
  });

  it('does not show the warning icon when metadata has neither deprecation nor vulnerabilities', () => {
    fixture.componentInstance.package = createPackageRow({ vulnerabilities: [] });
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('fa-icon[title]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('2.0.0');
  });

  it('hides row operation buttons when project selection is handled in solution details', () => {
    fixture.componentInstance.package = createPackageRow({ isInstalled: true, isOutdated: true });
    fixture.componentInstance.hideOperationButtons = true;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.actions')).toBeNull();
  });

  it('shows an additional warning beside the installed version using that version metadata', () => {
    fixture.componentInstance.package = createPackageRow({
      version: '2.0.0',
      installedVersion: '1.0.0',
      isInstalled: true,
      isOutdated: true,
      installedVersionMetadata: {
        ...createCatalogEntry('1.0.0'),
        deprecation: { reasons: ['Legacy'] },
        vulnerabilities: [{ advisoryUrl: 'https://example.test/advisory', severity: '3' }],
      },
    });
    fixture.detectChanges();

    const warningIcons = fixture.nativeElement.querySelectorAll('fa-icon[title]') as NodeListOf<HTMLElement>;
    expect(warningIcons).toHaveLength(1);
    expect(warningIcons[0].getAttribute('title')).toBe('Deprecated package; This package has vulnerabilities');
    expect(fixture.nativeElement.textContent).toContain('1.0.0');
    expect(fixture.nativeElement.textContent).toContain('2.0.0');
  });

  it('shows an accessible check badge on the package icon when installed', () => {
    fixture.componentInstance.package = createPackageRow({ isInstalled: true, isOutdated: false });
    fixture.detectChanges();

    const statusIcon = fixture.nativeElement.querySelector('svg.installed-status-icon') as SVGElement | null;
    expect(statusIcon).not.toBeNull();
    expect(statusIcon?.getAttribute('aria-label')).toBe('Installed');
    expect(statusIcon?.querySelector('path')?.getAttribute('d')).toBe('m6.5 12.5 3.5 3.5 7.5-8');
  });

  it('shows an update arrow and accessible update label on an outdated installed package', () => {
    fixture.componentInstance.package = createPackageRow({ isInstalled: true, isOutdated: true });
    fixture.detectChanges();

    const statusIcon = fixture.nativeElement.querySelector('svg.installed-status-icon') as SVGElement | null;
    expect(statusIcon?.getAttribute('aria-label')).toBe('Installed, update available');
    expect(statusIcon?.querySelector('path')?.getAttribute('d')).toBe('M12 17V7m0 0L7.5 11.5M12 7l4.5 4.5');
  });

  it('does not show an installed badge when the package is not installed', () => {
    fixture.componentInstance.package = createPackageRow({ isInstalled: false });
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('svg.installed-status-icon')).toBeNull();
  });

  it('shows the package source name when provided', () => {
    fixture.componentInstance.package = createPackageRow({ sourceName: 'Private feed' });
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Private feed');
  });

  it('uses installed-version metadata for the displayed version when it is also the latest', () => {
    fixture.componentInstance.package = createPackageRow({
      version: '1.0.0',
      installedVersion: '1.0.0',
      isInstalled: true,
      isOutdated: false,
      installedVersionMetadata: {
        ...createCatalogEntry('1.0.0'),
        vulnerabilities: [{ advisoryUrl: 'https://example.test/advisory', severity: '3' }],
      },
    });
    fixture.detectChanges();

    const warningIcons = fixture.nativeElement.querySelectorAll('fa-icon[title]') as NodeListOf<HTMLElement>;
    expect(warningIcons).toHaveLength(1);
    expect(warningIcons[0].getAttribute('title')).toBe('This package has vulnerabilities');
  });

  it('shows only the Install action and resolved version warning for transitive packages', () => {
    fixture.componentInstance.package = createPackageRow({
      version: '2.0.0',
      installedVersion: '1.0.0',
      isInstalled: false,
      isOutdated: false,
      isTransitive: true,
      installedVersionMetadata: {
        ...createCatalogEntry('1.0.0'),
        vulnerabilities: [{ advisoryUrl: 'https://example.test/advisory', severity: '3' }],
      },
    });
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('svg.installed-status-icon')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('1.0.0');
    expect(fixture.nativeElement.textContent).toContain('2.0.0');
    expect(fixture.nativeElement.querySelector('fa-icon[title]')?.getAttribute('title')).toBe('This package has vulnerabilities');
    const actionButtons = Array.from(fixture.nativeElement.querySelectorAll('.actions button') as NodeListOf<HTMLButtonElement>);
    expect(actionButtons).toHaveLength(1);
    expect(actionButtons[0].getAttribute('title')).toBe('Install Example.Package');
  });
});

function createCatalogEntry(version: string): NonNullable<PackageRowModel['installedVersionMetadata']> {
  return {
    '@id': '',
    id: 'Example.Package',
    version,
    description: '',
    authors: '',
    iconUrl: '',
    licenseUrl: '',
    projectUrl: '',
    tags: '',
    dependencyGroups: undefined,
    published: '',
    vulnerabilities: undefined,
  };
}

function createPackageRow(metadata: Partial<PackageRowModel>): PackageRowModel {
  return {
    id: 'Example.Package',
    version: '2.0.0',
    description: 'Example package',
    authors: 'Example',
    iconUrl: '',
    verified: false,
    installedVersion: '',
    isInstalled: false,
    isOutdated: false,
    sourceUrl: 'https://packages.example.test/v3/index.json',
    versions: undefined,
    ...metadata,
  };
}
