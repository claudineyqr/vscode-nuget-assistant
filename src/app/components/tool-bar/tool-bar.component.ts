import { ChangeDetectionStrategy, Component, OnInit } from '@angular/core';
import { FormControl, FormGroup, NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import { debounceTime } from 'rxjs/operators';
import { PackageSource } from '../../../shared/models/package-source';
import { SelectSourceMessage } from '../../../shared/models/ui-message';
import { Category } from '../../models/category';
import { ALL_PACKAGE_SOURCES, NUGET_ORG } from '../../models/constants';
import { PackageManagerService } from '../../services/package-manager.service';
import { VscodeService } from '../../services/vscode.service';
import { BaseComponent } from '../base-component';

type SearchFormGroup = FormGroup<{
  query: FormControl<string>;
  prerelease: FormControl<boolean>;
  showTransitive: FormControl<boolean>;
  showOnlyVulnerable: FormControl<boolean>;
  source: FormControl<PackageSource>;
}>;

@Component({
  selector: 'app-tool-bar',
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './tool-bar.component.html',
  styleUrl: './tool-bar.component.css',
  imports: [ReactiveFormsModule, FaIconComponent],
})
export class ToolBarComponent extends BaseComponent implements OnInit {
  public Category = Category;
  public packageSources: PackageSource[] = [];
  public currentCategory = Category.Browse;

  public readonly searchForm: SearchFormGroup;
  private hasReceivedSources = false;
  private hasUserSelectedSource = false;

  constructor(
    private readonly packageManager: PackageManagerService,
    private readonly fb: NonNullableFormBuilder,
    private readonly vscodeService: VscodeService
  ) {
    super();
    ALL_PACKAGE_SOURCES.name = $localize`:@@packageSource.all:All`;
    this.searchForm = this.fb.group({
      query: [''],
      prerelease: [false],
      showTransitive: [false],
      showOnlyVulnerable: [false],
      source: [ALL_PACKAGE_SOURCES],
    });
  }

  ngOnInit(): void {
    this.listenForSourcesChanges();
    this.listenForFormChanges();
    this.listenForCategoryChanges();
  }

  public refresh(): void {
    const { query, prerelease, showTransitive, showOnlyVulnerable, source } = this.searchForm.getRawValue();
    this.packageManager.changeShowTransitive(showTransitive);
    this.packageManager.changeShowOnlyVulnerable(showOnlyVulnerable);
    this.packageManager.queryForPackages(query, prerelease, source);
  }

  public reloadSources(): void {
    this.vscodeService.postMessage({ command: 'reload-sources' });
  }

  public manageNuGetConfig(): void {
    this.packageManager.openNuGetConfig();
  }

  private listenForSourcesChanges(): void {
    this.subscriptions.add(
      this.packageManager.currentSources.subscribe((newSources) => {
        const isSourceUpdate = this.hasReceivedSources;
        this.hasReceivedSources = true;
        this.packageSources = [ALL_PACKAGE_SOURCES, ...(newSources.length > 0 ? newSources : [NUGET_ORG])];

        this.updateSelectedSource();
        if (isSourceUpdate) {
          this.refresh();
        }
      })
    );
  }

  private updateSelectedSource(): void {
    const selectedSource = this.searchForm.controls.source.value;
    const preferredSourceUrl = this.packageManager.preferredSourceUrl;
    const preferredSourceExists = preferredSourceUrl !== undefined && this.packageSources.some((source) => source.url === preferredSourceUrl);
    const selectedSourceExists = this.packageSources.some((source) => source.url === selectedSource.url);
    const defaultSource =
      this.packageSources.find((source) => source.url === NUGET_ORG.url) ??
      this.packageSources.find((source) => source.name.toLowerCase().includes('nuget')) ??
      ALL_PACKAGE_SOURCES;
    const sourceToKeep =
      this.hasUserSelectedSource || (selectedSource !== ALL_PACKAGE_SOURCES && selectedSourceExists)
        ? selectedSource
        : defaultSource;
    const sourceUrl = preferredSourceUrl ?? sourceToKeep.url;
    const matchingSource = this.packageSources.find((source) => source.url === sourceUrl) ?? ALL_PACKAGE_SOURCES;
    if (matchingSource !== selectedSource) {
      this.searchForm.controls.source.setValue(matchingSource, { emitEvent: false });
    }
    if (preferredSourceExists || preferredSourceUrl === undefined) {
      return;
    }
    this.vscodeService.postMessage({ command: 'select-source', sourceUrl: matchingSource.url } as SelectSourceMessage);
  }

  private listenForFormChanges(): void {
    this.subscriptions.add(this.searchForm.valueChanges.pipe(debounceTime(500)).subscribe(() => this.refresh()));
    this.subscriptions.add(this.packageManager.packageSearchRequested.subscribe((query) => this.searchForm.controls.query.setValue(query)));
    this.subscriptions.add(
      this.searchForm.controls.source.valueChanges.subscribe((source) => {
        this.hasUserSelectedSource = true;
        this.packageManager.cancelOngoingRequests();
        this.vscodeService.postMessage({ command: 'select-source', sourceUrl: source.url } as SelectSourceMessage);
      })
    );
  }

  private listenForCategoryChanges(): void {
    this.subscriptions.add(
      this.packageManager.currentCategory.subscribe((category) => {
        this.currentCategory = category;
        this.refresh();
      })
    );
  }
}
