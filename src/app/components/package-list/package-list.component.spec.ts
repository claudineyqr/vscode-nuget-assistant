import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { By } from '@angular/platform-browser';
import { FaIconLibrary } from '@fortawesome/angular-fontawesome';
import { fas } from '@fortawesome/free-solid-svg-icons';
import { Category } from '../../models/category';
import { PackageRowModel } from '../../models/package-row-model';
import { PackageManagerService } from '../../services/package-manager.service';
import { PackageRowComponent } from '../package-row/package-row.component';
import { PackageListComponent } from './package-list.component';

describe('PackageListComponent selection', () => {
  const packages = new BehaviorSubject<PackageRowModel[] | null>(null);
  const selectedPackageId = new BehaviorSubject<string | null>(null);
  const selectedPackageSourceUrl = new BehaviorSubject<string | null>(null);
  const category = new BehaviorSubject<Category>(Category.Browse);
  const solutionMode = new BehaviorSubject(false);
  const showTransitivePackages = new BehaviorSubject(false);
  const packageManager = {
    currentPackages: packages,
    currentSelectedPackageId: selectedPackageId,
    currentSelectedPackageSourceUrl: selectedPackageSourceUrl,
    currentCategory: category,
    isSolutionMode: solutionMode,
    showTransitivePackages,
    installPackages: jest.fn(),
  };

  beforeEach(async () => {
    packages.next(null);
    selectedPackageId.next(null);
    selectedPackageSourceUrl.next(null);
    category.next(Category.Browse);
    solutionMode.next(false);
    showTransitivePackages.next(false);
    jest.clearAllMocks();
    await TestBed.configureTestingModule({
      imports: [PackageListComponent],
      providers: [{ provide: PackageManagerService, useValue: packageManager }],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);
  });

  it('selects all packages, clears selection, and installs the selected set', () => {
    const fixture = TestBed.createComponent(PackageListComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    const first = { id: 'one' } as PackageRowModel;
    const second = { id: 'two' } as PackageRowModel;
    component.packages = [first, second];

    component.selectAll({ target: { checked: true } } as unknown as Event);
    expect(component.areAllSelected).toBe(true);
    component.updateSelected();
    expect(packageManager.installPackages).toHaveBeenCalledWith([first, second]);
    expect(component.selectionService.isEmpty).toBe(true);

    component.selectAll({ target: { checked: false } } as unknown as Event);
    expect(component.selectionService.isEmpty).toBe(true);
  });

  it('shows bulk selection controls only for a non-empty updates list', () => {
    const fixture = TestBed.createComponent(PackageListComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    category.next(Category.Updates);
    expect(component.showSelectCheckboxes).toBe(false);
    packages.next([{ id: 'one' } as PackageRowModel]);
    expect(component.showSelectCheckboxes).toBe(true);
    category.next(Category.Browse);
    expect(component.showSelectCheckboxes).toBe(false);
  });

  it('highlights only the selected source when the same package ID appears in multiple feeds', () => {
    const fixture = TestBed.createComponent(PackageListComponent);
    fixture.detectChanges();
    packages.next([
      {
        id: 'Shared.Package', version: '1.0.0', description: 'First feed copy', authors: '', iconUrl: '', verified: false,
        installedVersion: '', isInstalled: false, isOutdated: false, sourceUrl: 'https://first.example/v3/index.json', versions: undefined,
      },
      {
        id: 'Shared.Package', version: '2.0.0', description: 'Second feed copy', authors: '', iconUrl: '', verified: false,
        installedVersion: '', isInstalled: false, isOutdated: false, sourceUrl: 'https://second.example/v3/index.json', versions: undefined,
      },
    ]);
    selectedPackageId.next('Shared.Package');
    selectedPackageSourceUrl.next('https://second.example/v3/index.json');
    fixture.detectChanges();

    const rows = fixture.debugElement.queryAll(By.directive(PackageRowComponent));
    expect(rows.map((row) => row.componentInstance.isActive)).toEqual([false, true]);
  });

  it('segments Installed packages into collapsible Top-level and optional Transitive groups with Top-level open by default', () => {
    const fixture = TestBed.createComponent(PackageListComponent);
    category.next(Category.Installed);
    packages.next([
      {
        id: 'Top.Package', version: '1.0.0', description: '', authors: '', iconUrl: '', verified: false,
        installedVersion: '1.0.0', isInstalled: true, isOutdated: false, isTransitive: false, sourceUrl: 'https://nuget.example', versions: undefined,
      },
      {
        id: 'Transitive.Package', version: '2.0.0', description: '', authors: '', iconUrl: '', verified: false,
        installedVersion: '2.0.0', isInstalled: false, isOutdated: false, isTransitive: true, sourceUrl: 'https://nuget.example', versions: undefined,
      },
    ]);
    fixture.detectChanges();

    const getHeaders = () =>
      Array.from(fixture.nativeElement.querySelectorAll('.package-section-header') as NodeListOf<HTMLButtonElement>);

    expect(getHeaders().map((header) => header.textContent?.trim())).toEqual(['Top-level packages (1)']);
    expect(getHeaders()[0].getAttribute('aria-expanded')).toBe('true');
    expect(fixture.debugElement.queryAll(By.directive(PackageRowComponent)).map((row) => row.componentInstance.package?.id)).toEqual(['Top.Package']);

    showTransitivePackages.next(true);
    fixture.detectChanges();

    expect(getHeaders().map((header) => header.textContent?.trim())).toEqual([
      'Top-level packages (1)',
      'Transitive packages (1)',
    ]);
    expect(fixture.debugElement.queryAll(By.directive(PackageRowComponent)).map((row) => row.componentInstance.package?.id)).toEqual([
      'Top.Package',
      'Transitive.Package',
    ]);

    getHeaders()[0].click();
    fixture.detectChanges();
    expect(getHeaders()[0].getAttribute('aria-expanded')).toBe('false');
    expect(fixture.debugElement.queryAll(By.directive(PackageRowComponent)).map((row) => row.componentInstance.package?.id)).toEqual([
      'Transitive.Package',
    ]);

    getHeaders()[1].click();
    fixture.detectChanges();
    expect(getHeaders()[1].getAttribute('aria-expanded')).toBe('false');
    expect(fixture.debugElement.queryAll(By.directive(PackageRowComponent))).toHaveLength(0);
  });

  it('clears stale bulk selection when currentPackages emits a new list', () => {
    const fixture = TestBed.createComponent(PackageListComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    const first = { id: 'one' } as PackageRowModel;
    const second = { id: 'two' } as PackageRowModel;
    packages.next([first, second]);
    component.selectRow(first);
    expect(component.selectionService.isEmpty).toBe(false);

    const clearSpy = jest.spyOn(component.selectionService, 'clear');
    packages.next([{ id: 'three' } as PackageRowModel]);

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(component.selectionService.isEmpty).toBe(true);
  });

  it('clears an active non-empty selection when selectAll is unchecked', () => {
    const fixture = TestBed.createComponent(PackageListComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    const first = { id: 'one' } as PackageRowModel;
    const second = { id: 'two' } as PackageRowModel;
    packages.next([first, second]);

    component.selectAll({ target: { checked: true } } as unknown as Event);
    expect(component.selectionService.selected).toEqual([first, second]);

    component.selectAll({ target: { checked: false } } as unknown as Event);
    expect(component.selectionService.isEmpty).toBe(true);
    expect(component.areAllSelected).toBe(false);
  });
});
