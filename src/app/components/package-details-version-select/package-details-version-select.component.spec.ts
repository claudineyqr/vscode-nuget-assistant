import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FaIconLibrary } from '@fortawesome/angular-fontawesome';
import { fas } from '@fortawesome/free-solid-svg-icons';
import { CatalogEntry } from '../../models/package-meta';
import { PackageDetailsVersionSelectComponent } from './package-details-version-select.component';

describe('PackageDetailsVersionSelectComponent', () => {
  let fixture: ComponentFixture<PackageDetailsVersionSelectComponent>;
  let component: PackageDetailsVersionSelectComponent;

  const versions: CatalogEntry[] = [
    createVersion('3.0.0'),
    createVersion('2.0.0', true),
    createVersion('1.0.0'),
  ];

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PackageDetailsVersionSelectComponent],
    }).compileComponents();
    TestBed.inject(FaIconLibrary).addIconPacks(fas);

    fixture = TestBed.createComponent(PackageDetailsVersionSelectComponent);
    component = fixture.componentInstance;
    component.versions = versions;
    component.value = versions[0];
    fixture.detectChanges();
  });

  it('opens downwards with a scrollable listbox and emits the clicked version', () => {
    const emitSpy = jest.spyOn(component.valueChange, 'emit');
    const trigger = fixture.nativeElement.querySelector('#package-version') as HTMLButtonElement;

    trigger.click();
    fixture.detectChanges();

    const menu = fixture.nativeElement.querySelector('.version-dropdown-menu') as HTMLElement | null;
    expect(menu).not.toBeNull();
    expect(menu?.classList.contains('top-full')).toBe(true);
    expect(menu?.classList.contains('overflow-y-auto')).toBe(true);

    const options = Array.from(fixture.nativeElement.querySelectorAll('.version-dropdown-option') as NodeListOf<HTMLButtonElement>);
    expect(options.map((option) => option.textContent?.trim())).toEqual(['3.0.0', '2.0.0 (Vulnerable)', '1.0.0']);

    options[1].click();
    fixture.detectChanges();

    expect(emitSpy).toHaveBeenCalledWith(versions[1]);
    expect(component.isOpen).toBe(false);
    expect(trigger.textContent?.trim()).toBe('2.0.0 (Vulnerable)');
  });

  it('supports keyboard navigation and closes on Escape or outside clicks', () => {
    const emitSpy = jest.spyOn(component.valueChange, 'emit');
    const trigger = fixture.nativeElement.querySelector('#package-version') as HTMLButtonElement;

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    fixture.detectChanges();
    expect(component.isOpen).toBe(true);
    expect(component.activeIndex).toBe(0);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(emitSpy).toHaveBeenCalledWith(versions[1]);
    expect(component.isOpen).toBe(false);

    trigger.click();
    fixture.detectChanges();
    expect(component.isOpen).toBe(true);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(component.isOpen).toBe(false);

    trigger.click();
    fixture.detectChanges();
    document.body.click();
    fixture.detectChanges();
    expect(component.isOpen).toBe(false);
  });

  it('resets open state and activeIndex via ngOnChanges when versions changes while open', () => {
    const trigger = fixture.nativeElement.querySelector('#package-version') as HTMLButtonElement;
    trigger.click();
    fixture.detectChanges();
    expect(component.isOpen).toBe(true);

    const updatedVersions = [createVersion('4.0.0'), versions[0]];
    fixture.componentRef.setInput('versions', updatedVersions);
    fixture.detectChanges();

    expect(component.isOpen).toBe(false);
    expect(component.activeIndex).toBe(1);
    expect(fixture.nativeElement.querySelector('.version-dropdown-menu')).toBeNull();
  });

  it('handles ArrowUp, Home, End, Space, Tab, and clamps index bounds', () => {
    const emitSpy = jest.spyOn(component.valueChange, 'emit');
    const trigger = fixture.nativeElement.querySelector('#package-version') as HTMLButtonElement;

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
    fixture.detectChanges();
    expect(component.isOpen).toBe(true);
    expect(component.activeIndex).toBe(versions.length - 1);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(component.activeIndex).toBe(versions.length - 1);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    expect(component.activeIndex).toBe(1);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    expect(component.activeIndex).toBe(0);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    expect(component.activeIndex).toBe(0);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    fixture.detectChanges();
    expect(emitSpy).toHaveBeenCalledWith(versions[1]);
    expect(component.isOpen).toBe(false);

    trigger.click();
    fixture.detectChanges();
    expect(component.isOpen).toBe(true);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    fixture.detectChanges();
    expect(component.isOpen).toBe(false);
    expect(emitSpy).toHaveBeenCalledTimes(1);
  });
});

function createVersion(version: string, vulnerable = false): CatalogEntry {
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
    vulnerabilities: vulnerable ? [{ advisoryUrl: 'https://example.test/advisory', severity: '3' }] : undefined,
  };
}
