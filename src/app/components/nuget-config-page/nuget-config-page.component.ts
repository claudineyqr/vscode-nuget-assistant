import { ChangeDetectionStrategy, Component, HostListener, OnInit } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import { ExtensionMessage } from '../../../shared/models/extension-message';
import { NuGetConfigFileInfo, NuGetConfigSnapshot } from '../../../shared/models/nuget-config';
import { isValidNuGetConfigSourceName, isValidNuGetConfigSourceUrl } from '../../../shared/utils/nuget-config-validation';
import { NuGetConfigService } from '../../services/nuget-config.service';
import { BaseComponent } from '../base-component';
import { NuGetConfigSourceDialogComponent } from '../nuget-config-source-dialog/nuget-config-source-dialog.component';
import {
  computeDraftSignature,
  DEFAULT_SOURCE_FORM_VALUE,
  resolveSourceDraft,
  SourceDraft,
  toSourceDraft,
  toSourceUpdates,
} from './nuget-config-draft';

type SourceFormGroup = FormGroup<{
  name: FormControl<string>;
  url: FormControl<string>;
  enabled: FormControl<boolean>;
  username: FormControl<string>;
  password: FormControl<string>;
  removeCredentials: FormControl<boolean>;
}>;

interface EditingState {
  index: number | null;
}

@Component({
  selector: 'app-nuget-config-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './nuget-config-page.component.html',
  styleUrl: './nuget-config-page.component.css',
  imports: [ReactiveFormsModule, FaIconComponent, NuGetConfigSourceDialogComponent],
})
export class NuGetConfigPageComponent extends BaseComponent implements OnInit {
  public readonly fileControl = new FormControl('', { nonNullable: true });
  public readonly sourceForm: SourceFormGroup;

  public isLoading = true;
  public isSaving = false;
  public files: NuGetConfigFileInfo[] = [];
  public selectedFilePath = '';
  public fileExists = true;
  public sources: SourceDraft[] = [];
  public errorMessage: string | null = null;
  public pendingFilePath: string | null = null;
  public editing: EditingState | null = null;
  public editingHasPassword = false;

  public readonly fileSectionLabel = $localize`:@@nugetConfig.file.label:Configuration file`;

  private baselineSignature = '';
  private readonly fileLabels: Record<NuGetConfigFileInfo['kind'], string> = {
    user: $localize`:@@nugetConfig.file.user:User configuration`,
    additional: $localize`:@@nugetConfig.file.additional:Additional configuration`,
    project: $localize`:@@nugetConfig.file.project:Project configuration`,
  };

  public get isDirty(): boolean {
    return computeDraftSignature(this.sources) !== this.baselineSignature;
  }

  constructor(
    private readonly configService: NuGetConfigService,
    private readonly fb: NonNullableFormBuilder
  ) {
    super();
    this.sourceForm = this.fb.group({
      name: ['', [Validators.required, Validators.maxLength(200), NuGetConfigPageComponent.sourceNameValidator]],
      url: ['', [Validators.required, Validators.maxLength(4096), NuGetConfigPageComponent.sourceUrlValidator]],
      enabled: [true],
      username: ['', [Validators.maxLength(4096)]],
      password: ['', [Validators.maxLength(4096)]],
      removeCredentials: [false],
    });
  }

  ngOnInit(): void {
    this.listenForConfigState();
    this.subscriptions.add(this.fileControl.valueChanges.subscribe((filePath) => this.requestFileChange(filePath)));
  }

  public getFileKindLabel(file: NuGetConfigFileInfo): string {
    return this.fileLabels[file.kind];
  }

  public getFileLabel(file: NuGetConfigFileInfo): string {
    return `${this.getFileKindLabel(file)} — ${file.path}`;
  }

  public requestFileChange(filePath: string): void {
    if (!filePath || filePath === this.selectedFilePath) {
      return;
    }
    if (this.isDirty) {
      this.pendingFilePath = filePath;
      this.fileControl.setValue(this.selectedFilePath, { emitEvent: false });
      return;
    }
    this.loadFile(filePath);
  }

  public startAdd(): void {
    this.editing = { index: null };
    this.editingHasPassword = false;
    this.errorMessage = null;
    this.sourceForm.reset(DEFAULT_SOURCE_FORM_VALUE);
  }

  public startEdit(source: SourceDraft, index: number): void {
    this.editing = { index };
    this.editingHasPassword = source.hasPassword;
    this.errorMessage = null;
    this.sourceForm.reset({
      name: source.name,
      url: source.url,
      enabled: source.enabled,
      username: source.username,
      password: source.password ?? '',
      removeCredentials: false,
    });
  }

  public cancelEdit(): void {
    this.editing = null;
    this.editingHasPassword = false;
    this.sourceForm.reset(DEFAULT_SOURCE_FORM_VALUE);
  }

  public applySource(): void {
    if (!this.editing) {
      return;
    }
    this.sourceForm.markAllAsTouched();
    if (this.sourceForm.invalid) {
      return;
    }

    const value = this.sourceForm.getRawValue();
    const index = this.editing.index;
    const trimmedName = value.name.trim();
    const duplicate = this.sources.some(
      (source, sourceIndex) => sourceIndex !== index && source.name.toLowerCase() === trimmedName.toLowerCase()
    );
    if (duplicate) {
      this.sourceForm.controls.name.setErrors({ duplicate: true });
      return;
    }

    const existing = index === null ? undefined : this.sources[index];
    const resolved = resolveSourceDraft(value, existing, index === null);
    if (!resolved.ok) {
      this.sourceForm.controls[resolved.field].setErrors(resolved.error);
      return;
    }

    if (index === null) {
      this.sources.push(resolved.draft);
    } else {
      this.sources[index] = resolved.draft;
    }
    this.errorMessage = null;
    this.cancelEdit();
  }

  public moveSource(index: number, offset: -1 | 1): void {
    const target = index + offset;
    if (index < 0 || target < 0 || target >= this.sources.length) {
      return;
    }
    [this.sources[index], this.sources[target]] = [this.sources[target], this.sources[index]];
    if (this.editing?.index === index) {
      this.editing = { index: target };
    } else if (this.editing?.index === target) {
      this.editing = { index };
    }
    this.errorMessage = null;
  }

  public removeSource(source: SourceDraft): void {
    const index = this.sources.indexOf(source);
    if (index === -1) {
      return;
    }
    this.sources.splice(index, 1);
    if (this.editing) {
      if (this.editing.index === index) {
        this.cancelEdit();
      } else if (this.editing.index !== null && this.editing.index > index) {
        this.editing = { index: this.editing.index - 1 };
      }
    }
    this.errorMessage = null;
  }

  public toggleEnabled(source: SourceDraft, event: Event): void {
    source.enabled = (event.target as HTMLInputElement).checked;
    this.errorMessage = null;
  }

  public save(): void {
    if (!this.isDirty || this.isSaving || this.isLoading || this.editing) {
      return;
    }
    this.errorMessage = null;
    this.configService.save(this.selectedFilePath, toSourceUpdates(this.sources));
  }

  public cancel(): void {
    this.editing = null;
    this.editingHasPassword = false;
    this.errorMessage = null;
    this.pendingFilePath = null;
    this.configService.load(this.selectedFilePath || undefined);
  }

  public confirmDiscard(): void {
    if (!this.pendingFilePath) {
      return;
    }
    const filePath = this.pendingFilePath;
    this.pendingFilePath = null;
    this.loadFile(filePath);
  }

  public cancelDiscard(): void {
    this.pendingFilePath = null;
    this.fileControl.setValue(this.selectedFilePath, { emitEvent: false });
  }

  @HostListener('window:message', ['$event'])
  public messageFromExtension(event: MessageEvent<ExtensionMessage>): void {
    const message = event.data;
    if (message.type === 'nuget-config') {
      this.configService.changeConfig(message.data as NuGetConfigSnapshot);
    } else if (message.type === 'nuget-config-saved') {
      this.configService.changeSaved(message.data as NuGetConfigSnapshot);
    } else if (message.type === 'nuget-config-error') {
      this.configService.changeError(message.error ?? '');
    }
  }

  @HostListener('document:keydown.escape')
  public onEscape(): void {
    if (!this.editing) {
      this.cancel();
    }
  }

  private listenForConfigState(): void {
    this.subscriptions.add(
      this.configService.config.subscribe((snapshot) => {
        if (snapshot) {
          this.applySnapshot(snapshot);
        }
      })
    );
    this.subscriptions.add(
      this.configService.loading.subscribe((isLoading) => {
        this.isLoading = isLoading;
        this.updateFileControlDisabledState();
      })
    );
    this.subscriptions.add(
      this.configService.saving.subscribe((isSaving) => {
        this.isSaving = isSaving;
        this.updateFileControlDisabledState();
      })
    );
    this.subscriptions.add(
      this.configService.error.subscribe((error) => {
        if (error !== null) {
          this.errorMessage = error;
          this.fileControl.setValue(this.selectedFilePath, { emitEvent: false });
        }
      })
    );
  }

  private applySnapshot(snapshot: NuGetConfigSnapshot): void {
    this.files = snapshot.files;
    this.selectedFilePath = snapshot.selectedFilePath;
    this.fileExists = snapshot.fileExists;
    this.sources = snapshot.sources.map(toSourceDraft);
    this.baselineSignature = computeDraftSignature(this.sources);
    this.fileControl.setValue(snapshot.selectedFilePath, { emitEvent: false });
    this.pendingFilePath = null;
    this.editing = null;
    this.editingHasPassword = false;
    this.errorMessage = null;
  }

  private loadFile(filePath: string): void {
    this.editing = null;
    this.editingHasPassword = false;
    this.errorMessage = null;
    this.configService.load(filePath);
  }

  private updateFileControlDisabledState(): void {
    if (this.isLoading || this.isSaving) {
      this.fileControl.disable({ emitEvent: false });
    } else {
      this.fileControl.enable({ emitEvent: false });
    }
  }

  private static sourceNameValidator(control: AbstractControl): ValidationErrors | null {
    const value = control.value;
    if (typeof value !== 'string' || value.trim().length === 0) {
      return null;
    }
    return isValidNuGetConfigSourceName(value) ? null : { invalidSourceName: true };
  }

  private static sourceUrlValidator(control: AbstractControl): ValidationErrors | null {
    const value = control.value;
    if (typeof value !== 'string' || value.trim().length === 0) {
      return null;
    }
    return isValidNuGetConfigSourceUrl(value.trim()) ? null : { invalidSourceUrl: true };
  }
}
