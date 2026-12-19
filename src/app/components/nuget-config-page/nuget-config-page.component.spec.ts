import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { BehaviorSubject, Observable } from 'rxjs';
import { FaIconLibrary } from '@fortawesome/angular-fontawesome';
import { fas } from '@fortawesome/free-solid-svg-icons';

import { NuGetConfigSnapshot } from '../../../shared/models/nuget-config';
import { NuGetConfigService } from '../../services/nuget-config.service';
import { NuGetConfigPageComponent } from './nuget-config-page.component';

describe('NuGetConfigPageComponent', () => {
  let fixture: ComponentFixture<NuGetConfigPageComponent>;
  let component: NuGetConfigPageComponent;
  let config: BehaviorSubject<NuGetConfigSnapshot | null>;
  let loading: BehaviorSubject<boolean>;
  let saving: BehaviorSubject<boolean>;
  let configError: BehaviorSubject<string | null>;
  const configServiceMock: {
    config: Observable<NuGetConfigSnapshot | null>;
    loading: Observable<boolean>;
    saving: Observable<boolean>;
    error: Observable<string | null>;
    load: jest.Mock;
    save: jest.Mock;
    changeConfig: jest.Mock;
    changeSaved: jest.Mock;
    changeError: jest.Mock;
  } = {
    config: new BehaviorSubject<NuGetConfigSnapshot | null>(null).asObservable(),
    loading: new BehaviorSubject<boolean>(false).asObservable(),
    saving: new BehaviorSubject<boolean>(false).asObservable(),
    error: new BehaviorSubject<string | null>(null).asObservable(),
    load: jest.fn(),
    save: jest.fn(),
    changeConfig: jest.fn(),
    changeSaved: jest.fn(),
    changeError: jest.fn(),
  };

  const snapshot: NuGetConfigSnapshot = {
    files: [
      { path: 'C:\\Users\\Dev\\AppData\\Roaming\\NuGet\\NuGet.Config', kind: 'user', exists: true },
      { path: 'C:\\repo\\NuGet.Config', kind: 'project', exists: true },
    ],
    selectedFilePath: 'C:\\Users\\Dev\\AppData\\Roaming\\NuGet\\NuGet.Config',
    fileExists: true,
    sources: [
      {
        name: 'nuget.org',
        url: 'https://api.nuget.org/v3/index.json',
        enabled: true,
        hasPassword: false,
      },
      {
        name: 'Private',
        url: 'https://private.example/v3/index.json',
        enabled: true,
        username: 'user',
        password: 'secret',
        hasPassword: true,
      },
    ],
  };

  beforeEach(async () => {
    config = new BehaviorSubject<NuGetConfigSnapshot | null>(null);
    loading = new BehaviorSubject<boolean>(false);
    saving = new BehaviorSubject<boolean>(false);
    configError = new BehaviorSubject<string | null>(null);
    jest.clearAllMocks();
    configServiceMock.config = config.asObservable();
    configServiceMock.loading = loading.asObservable();
    configServiceMock.saving = saving.asObservable();
    configServiceMock.error = configError.asObservable();

    await TestBed.configureTestingModule({
      imports: [NuGetConfigPageComponent, ReactiveFormsModule],
      providers: [{ provide: NuGetConfigService, useValue: configServiceMock }],
    }).compileComponents();

    TestBed.inject(FaIconLibrary).addIconPacks(fas);
    fixture = TestBed.createComponent(NuGetConfigPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('renders a static configuration file block when only one file is available', () => {
    const singleFileSnapshot: NuGetConfigSnapshot = {
      ...snapshot,
      files: [snapshot.files[0]],
    };
    config.next(singleFileSnapshot);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('select#nuget-config-file')).toBeNull();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('User configuration');
    expect(text.split(snapshot.files[0].path).length - 1).toBe(1);
  });

  it('renders a dropdown selector when multiple configuration files are available', () => {
    config.next(snapshot);
    fixture.detectChanges();

    const select = fixture.nativeElement.querySelector('select#nuget-config-file') as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    expect(select?.options).toHaveLength(2);
  });

  it('routes extension messages into the configuration state', () => {
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'nuget-config', data: snapshot },
    }));
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'nuget-config-saved', data: snapshot },
    }));
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'nuget-config-error', error: 'Invalid configuration' },
    }));

    expect(configServiceMock.changeConfig).toHaveBeenCalledWith(snapshot);
    expect(configServiceMock.changeSaved).toHaveBeenCalledWith(snapshot);
    expect(configServiceMock.changeError).toHaveBeenCalledWith('Invalid configuration');
  });

  it('applies a loaded snapshot and populates saved credentials in the editor', () => {
    config.next(snapshot);
    fixture.detectChanges();

    expect(component.selectedFilePath).toBe(snapshot.selectedFilePath);
    expect(component.sources).toHaveLength(2);
    expect(component.sources[1].username).toBe('user');
    expect(component.sources[1].password).toBe('secret');
    expect(component.sources[1].hasPassword).toBe(true);
    expect(component.isDirty).toBe(false);

    component.startEdit(component.sources[1], 1);
    expect(component.sourceForm.get('username')?.value).toBe('user');
    expect(component.sourceForm.get('password')?.value).toBe('secret');

    component.applySource();
    expect(component.isDirty).toBe(false);
  });

  it('adds a source and sends credentials on save', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.startAdd();
    component.sourceForm.setValue({
      name: 'New feed',
      url: 'https://new.example/v3/index.json',
      enabled: true,
      username: 'new-user',
      password: 'new-pass',
      removeCredentials: false,
    });
    component.applySource();

    expect(component.sources).toHaveLength(3);
    expect(component.sources[2]).toMatchObject({
      name: 'New feed',
      url: 'https://new.example/v3/index.json',
      username: 'new-user',
      hasPassword: true,
      credentialAction: 'replace',
    });

    component.save();

    expect(configServiceMock.save).toHaveBeenCalledWith(snapshot.selectedFilePath, [
      expect.objectContaining({ name: 'nuget.org' }),
      expect.objectContaining({ name: 'Private' }),
      expect.objectContaining({
        name: 'New feed',
        credentials: { action: 'replace', username: 'new-user', password: 'new-pass' },
      }),
    ]);
  });

  it('keeps an existing password when credentials are unchanged', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.startEdit(component.sources[1], 1);
    component.sourceForm.patchValue({
      name: 'Private',
      url: 'https://private.example/v3/index.json?updated=1',
      enabled: true,
      removeCredentials: false,
    });
    component.applySource();

    expect(component.sources[1]).toMatchObject({
      credentialAction: 'keep',
      password: 'secret',
      hasPassword: true,
    });
    expect(component.isDirty).toBe(true);

    component.save();

    expect(configServiceMock.save).toHaveBeenCalledWith(
      snapshot.selectedFilePath,
      expect.arrayContaining([
        expect.objectContaining({ name: 'Private', credentials: { action: 'keep' } }),
      ])
    );
  });

  it('replaces stored credentials when the saved password is updated', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.startEdit(component.sources[1], 1);
    component.sourceForm.patchValue({
      password: 'updated-secret',
    });
    component.applySource();

    expect(component.sources[1]).toMatchObject({
      credentialAction: 'replace',
      username: 'user',
      password: 'updated-secret',
      hasPassword: true,
    });

    component.save();

    expect(configServiceMock.save).toHaveBeenCalledWith(
      snapshot.selectedFilePath,
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Private',
          credentials: { action: 'replace', username: 'user', password: 'updated-secret' },
        }),
      ])
    );
  });

  it('requires a password when the displayed saved password is cleared', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.startEdit(component.sources[1], 1);
    component.sourceForm.patchValue({
      password: '',
    });
    component.applySource();

    expect(component.sourceForm.get('password')?.hasError('passwordRequired')).toBe(true);
    expect(component.editing).not.toBeNull();
  });

  it('reorders sources and marks the page dirty', () => {
    config.next(snapshot);
    fixture.detectChanges();

    const originalNames = component.sources.map((source) => source.name);
    component.moveSource(1, -1);

    expect(component.sources.map((source) => source.name)).toEqual([originalNames[1], originalNames[0]]);
    expect(component.isDirty).toBe(true);

    component.moveSource(0, -1);
    component.moveSource(1, 1);
    expect(component.sources.map((source) => source.name)).toEqual([originalNames[1], originalNames[0]]);
  });

  it('keeps the source dialog open on Escape', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.startAdd();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(component.editing).not.toBeNull();
  });

  it('rejects duplicate source names', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.startAdd();
    component.sourceForm.setValue({
      name: 'nuget.org',
      url: 'https://duplicate.example/v3/index.json',
      enabled: true,
      username: '',
      password: '',
      removeCredentials: false,
    });
    component.applySource();

    expect(component.sources).toHaveLength(2);
    expect(component.sourceForm.get('name')?.hasError('duplicate')).toBe(true);
  });

  it('asks before discarding changes when switching files', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.startAdd();
    component.sourceForm.setValue({
      name: 'New feed',
      url: 'https://new.example/v3/index.json',
      enabled: true,
      username: '',
      password: '',
      removeCredentials: false,
    });
    component.applySource();

    component.requestFileChange('C:\\repo\\NuGet.Config');

    expect(component.pendingFilePath).toBe('C:\\repo\\NuGet.Config');
    expect(component.fileControl.value).toBe(snapshot.selectedFilePath);

    component.confirmDiscard();

    expect(configServiceMock.load).toHaveBeenCalledWith('C:\\repo\\NuGet.Config');
  });

  it('shows extension errors and restores the selected file', () => {
    config.next(snapshot);
    fixture.detectChanges();

    configError.next('The configuration file is not valid.');

    expect(component.errorMessage).toBe('The configuration file is not valid.');
    expect(component.fileControl.value).toBe(snapshot.selectedFilePath);
  });

  it('reloads the selected file when cancelled, without leaving the page', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.startAdd();
    component.sourceForm.setValue({
      name: 'New feed',
      url: 'https://new.example/v3/index.json',
      enabled: true,
      username: '',
      password: '',
      removeCredentials: false,
    });
    component.applySource();
    expect(component.isDirty).toBe(true);

    component.cancel();

    expect(configServiceMock.load).toHaveBeenCalledWith(snapshot.selectedFilePath);
    expect(component.pendingFilePath).toBeNull();
  });

  it('adjusts or cancels editing when removing sources and ignores unknown sources', () => {
    config.next(snapshot);
    fixture.detectChanges();

    const unknownSource = { ...component.sources[0], name: 'Unknown' };
    component.removeSource(unknownSource);
    expect(component.sources).toHaveLength(2);
    expect(component.isDirty).toBe(false);

    // Deleting a source before the currently edited source decrements editing.index
    component.startEdit(component.sources[1], 1);
    component.removeSource(component.sources[0]);
    expect(component.editing).toEqual({ index: 0 });

    component.sourceForm.patchValue({ url: 'https://private.example/v3/updated.json' });
    component.applySource();
    expect(component.sources).toHaveLength(1);
    expect(component.sources[0]).toMatchObject({
      name: 'Private',
      url: 'https://private.example/v3/updated.json',
    });

    // Deleting the currently edited source cancels editing
    component.startEdit(component.sources[0], 0);
    component.removeSource(component.sources[0]);
    expect(component.editing).toBeNull();
    expect(component.editingHasPassword).toBe(false);
    expect(component.sources).toHaveLength(0);
  });

  it('does not save when clean, loading, saving, or editing a source', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.save();
    expect(configServiceMock.save).not.toHaveBeenCalled();

    component.moveSource(1, -1);
    expect(component.isDirty).toBe(true);

    loading.next(true);
    component.save();
    expect(configServiceMock.save).not.toHaveBeenCalled();
    loading.next(false);

    saving.next(true);
    component.save();
    expect(configServiceMock.save).not.toHaveBeenCalled();
    saving.next(false);

    component.startAdd();
    component.save();
    expect(configServiceMock.save).not.toHaveBeenCalled();
  });

  it('blocks invalid source names and URLs via custom sourceForm validators', () => {
    config.next(snapshot);
    fixture.detectChanges();

    component.startAdd();
    component.sourceForm.setValue({
      name: 'Invalid\u0007Name',
      url: 'https://user:pass@private.example/v3/index.json',
      enabled: true,
      username: '',
      password: '',
      removeCredentials: false,
    });
    component.applySource();

    expect(component.sourceForm.controls.name.hasError('invalidSourceName')).toBe(true);
    expect(component.sourceForm.controls.url.hasError('invalidSourceUrl')).toBe(true);
    expect(component.sources).toHaveLength(2);
    expect(component.editing).not.toBeNull();

    component.sourceForm.patchValue({
      name: 'Valid Name',
      url: 'ftp://private.example/v3/index.json',
    });
    component.applySource();

    expect(component.sourceForm.controls.name.errors).toBeNull();
    expect(component.sourceForm.controls.url.hasError('invalidSourceUrl')).toBe(true);
    expect(component.sources).toHaveLength(2);
  });
});
