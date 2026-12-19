import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { NuGetConfigSnapshot } from '../../shared/models/nuget-config';
import { NuGetConfigService } from './nuget-config.service';
import { VscodeService } from './vscode.service';

describe('NuGetConfigService', () => {
  let service: NuGetConfigService;
  let vscodeServiceMock: { postMessage: jest.Mock; postMessages: jest.Mock };

  const snapshot: NuGetConfigSnapshot = {
    files: [{ path: 'C:\\NuGet.Config', kind: 'user', exists: true }],
    selectedFilePath: 'C:\\NuGet.Config',
    fileExists: true,
    sources: [{ name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true, hasPassword: false }],
  };

  beforeEach(() => {
    vscodeServiceMock = { postMessage: jest.fn(), postMessages: jest.fn() };
    TestBed.configureTestingModule({
      providers: [{ provide: VscodeService, useValue: vscodeServiceMock }],
    });
    service = TestBed.inject(NuGetConfigService);
  });

  test('applies snapshots and errors to the observable state', async () => {
    service.changeConfig(snapshot);
    expect(await firstValueFrom(service.config)).toBe(snapshot);
    expect(await firstValueFrom(service.loading)).toBe(false);

    service.changeError('Invalid configuration');
    expect(await firstValueFrom(service.error)).toBe('Invalid configuration');
    expect(await firstValueFrom(service.loading)).toBe(false);
  });

  test('tracks saving lifecycle transitions and clears prior errors on load and save', async () => {
    const updatedSnapshot: NuGetConfigSnapshot = {
      ...snapshot,
      sources: [{ name: 'internal', url: 'https://internal.example/v3/index.json', enabled: true, hasPassword: false }],
    };

    service.changeError('Initial failure');
    expect(await firstValueFrom(service.error)).toBe('Initial failure');
    expect(await firstValueFrom(service.loading)).toBe(false);
    expect(await firstValueFrom(service.saving)).toBe(false);

    service.load('C:\\repo\\NuGet.Config');
    expect(await firstValueFrom(service.loading)).toBe(true);
    expect(await firstValueFrom(service.error)).toBeNull();

    service.changeError('Load failed');
    service.save('C:\\NuGet.Config', [{ name: 'internal', url: 'https://internal.example/v3/index.json', enabled: true }]);
    expect(await firstValueFrom(service.saving)).toBe(true);
    expect(await firstValueFrom(service.error)).toBeNull();

    service.changeSaved(updatedSnapshot);
    expect(await firstValueFrom(service.saving)).toBe(false);
    expect(await firstValueFrom(service.config)).toBe(updatedSnapshot);
    expect(await firstValueFrom(service.error)).toBeNull();

    service.save('C:\\NuGet.Config', []);
    expect(await firstValueFrom(service.saving)).toBe(true);

    service.changeError('Permission denied');
    expect(await firstValueFrom(service.saving)).toBe(false);
    expect(await firstValueFrom(service.loading)).toBe(false);
    expect(await firstValueFrom(service.error)).toBe('Permission denied');
  });
});
