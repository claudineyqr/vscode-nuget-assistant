import { AsyncPipe } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';

import { PackageOperationStatus } from '../../../shared/models/extension-message';
import { PackageManagerService } from '../../services/package-manager.service';
import { PackageWorkspaceComponent } from './package-workspace.component';

describe('PackageWorkspaceComponent', () => {
  let fixture: ComponentFixture<PackageWorkspaceComponent>;
  let component: PackageWorkspaceComponent;
  const currentPackageOperation = new BehaviorSubject<PackageOperationStatus | null>(null);
  const packageManagerMock = {
    currentPackageOperation,
    cancelCurrentPackageOperation: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    currentPackageOperation.next(null);

    await TestBed.configureTestingModule({
      imports: [PackageWorkspaceComponent],
      providers: [{ provide: PackageManagerService, useValue: packageManagerMock }],
    })
      .overrideComponent(PackageWorkspaceComponent, {
        set: {
          imports: [AsyncPipe],
          schemas: [NO_ERRORS_SCHEMA],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(PackageWorkspaceComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  test.each([
    ['install', 'Installing'],
    ['update', 'Updating'],
    ['remove', 'Uninstalling'],
  ] as const)('provides the %s operation label', (action, label) => {
    expect(component.getOperationLabel(action)).toBe(label);
  });

  test('renders the single-package operation banner, forwards cancel clicks, and clears on completion', () => {
    currentPackageOperation.next({ action: 'install', packageId: 'Newtonsoft.Json' });
    fixture.detectChanges();

    const banner = fixture.nativeElement.querySelector('output.package-operation[aria-live="polite"][aria-atomic="true"]') as HTMLElement | null;
    expect(banner).not.toBeNull();
    expect(banner?.textContent?.replace(/\s+/g, ' ').trim()).toContain('Installing Newtonsoft.Json...');

    const cancelButton = banner?.querySelector('button[aria-label="Cancel operation"]') as HTMLButtonElement | null;
    expect(cancelButton).not.toBeNull();
    cancelButton?.click();
    expect(packageManagerMock.cancelCurrentPackageOperation).toHaveBeenCalledTimes(1);

    currentPackageOperation.next(null);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('output.package-operation')).toBeNull();
  });

  test('renders the multi-package batch banner when packageCount is greater than 1 and clears on completion', () => {
    currentPackageOperation.next({ action: 'update', packageId: 'Newtonsoft.Json', packageCount: 3 });
    fixture.detectChanges();

    const banner = fixture.nativeElement.querySelector('output.package-operation') as HTMLElement | null;
    expect(banner).not.toBeNull();
    expect(banner?.textContent?.replace(/\s+/g, ' ').trim()).toContain('Updating 3 packages...');
    expect(banner?.textContent).not.toContain('Newtonsoft.Json');

    currentPackageOperation.next(null);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('output.package-operation')).toBeNull();
  });
});
