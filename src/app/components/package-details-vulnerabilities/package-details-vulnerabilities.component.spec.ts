import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FaIconLibrary } from '@fortawesome/angular-fontawesome';
import { fas } from '@fortawesome/free-solid-svg-icons';

import { PackageDetailsVulnerabilitiesComponent } from './package-details-vulnerabilities.component';

describe('PackageDetailsVulnerabilitiesComponent', () => {
  let component: PackageDetailsVulnerabilitiesComponent;
  let fixture: ComponentFixture<PackageDetailsVulnerabilitiesComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PackageDetailsVulnerabilitiesComponent],
    }).compileComponents();

    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    fixture = TestBed.createComponent(PackageDetailsVulnerabilitiesComponent);
    component = fixture.componentInstance;
  });

  it.each([undefined, []])('renders nothing when vulnerabilities is %p', (vulnerabilities) => {
    component.vulnerabilities = vulnerabilities;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.vulnerabilities-container')).toBeNull();
    expect(fixture.nativeElement.textContent.trim()).toBe('');
  });

  it('renders the vulnerability count and advisory entries when vulnerabilities exist', () => {
    component.vulnerabilities = [
      { advisoryUrl: 'https://github.com/advisories/GHSA-1111', severity: '2' },
      { advisoryUrl: 'https://github.com/advisories/GHSA-2222', severity: '3' },
    ];
    fixture.detectChanges();

    const container = fixture.nativeElement.querySelector('.vulnerabilities-container') as HTMLElement | null;
    expect(container).not.toBeNull();
    expect(container?.textContent).toContain('Vulnerabilities detected (2)');

    const entries = Array.from(fixture.nativeElement.querySelectorAll('.vulnerability') as NodeListOf<HTMLElement>);
    expect(entries).toHaveLength(2);
    expect(entries[0].textContent).toContain('high severity');
    expect(entries[0].querySelector('a')?.getAttribute('href')).toBe('https://github.com/advisories/GHSA-1111');
    expect(entries[1].textContent).toContain('critical severity');
    expect(entries[1].querySelector('a')?.getAttribute('href')).toBe('https://github.com/advisories/GHSA-2222');
  });
});
