import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PackageDetailsDependenciesComponent } from './package-details-dependencies.component';

describe('PackageDetailsDependenciesComponent', () => {
  let component: PackageDetailsDependenciesComponent;
  let fixture: ComponentFixture<PackageDetailsDependenciesComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PackageDetailsDependenciesComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(PackageDetailsDependenciesComponent);
    component = fixture.componentInstance;
  });

  it.each([undefined, []])('renders nothing when dependencyGroups is %p', (dependencyGroups) => {
    component.dependencyGroups = dependencyGroups;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.dependencies-container')).toBeNull();
    expect(fixture.nativeElement.textContent.trim()).toBe('');
  });

  it('renders No dependencies for empty groups and formatted dependency entries when present', () => {
    component.dependencyGroups = [
      {
        targetFramework: 'net8.0',
        dependencies: [],
      },
      {
        targetFramework: 'netstandard2.0',
        dependencies: [
          { id: 'System.Text.Json', range: '[8.0.0, 9.0.0)' },
          { id: 'Microsoft.Extensions.Logging', range: '8.0.0' },
        ],
      },
    ];
    fixture.detectChanges();

    const groups = Array.from(fixture.nativeElement.querySelectorAll('.group') as NodeListOf<HTMLElement>);
    expect(groups).toHaveLength(2);

    expect(groups[0].querySelector('.group-name')?.textContent?.trim()).toBe('net8.0');
    expect(groups[0].textContent?.replace(/\s+/g, ' ').trim()).toContain('No dependencies');

    expect(groups[1].querySelector('.group-name')?.textContent?.trim()).toBe('netstandard2.0');
    const deps = Array.from(groups[1].querySelectorAll('.dependency') as NodeListOf<HTMLElement>);
    expect(deps).toHaveLength(2);
    expect(deps[0].querySelector('.id')?.textContent?.trim()).toBe('System.Text.Json');
    expect(deps[0].querySelector('.range')?.textContent?.trim()).toBe('(>=8.0.0 && <9.0.0)');
    expect(deps[1].querySelector('.id')?.textContent?.trim()).toBe('Microsoft.Extensions.Logging');
    expect(deps[1].querySelector('.range')?.textContent?.trim()).toBe('(>=8.0.0)');
  });
});
