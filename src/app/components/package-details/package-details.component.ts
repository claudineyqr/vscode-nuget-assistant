import { ChangeDetectionStrategy, Component, Inject, LOCALE_ID, OnInit } from '@angular/core';
import { FormControl } from '@angular/forms';
import { Project } from '../../../shared/models/project';
import { PackageRowModel } from '../../models/package-row-model';
import { CatalogEntry } from '../../models/package-meta';
import { PackageManagerService } from '../../services/package-manager.service';
import { Category } from '../../models/category';

import { BaseComponent } from '../base-component';
import { DatePipe } from '@angular/common';
import { LoadingSpinnerComponent } from '../loading-spinner/loading-spinner.component';
import { FaIconComponent } from '@fortawesome/angular-fontawesome';
import { ProjectSelectionComponent } from '../project-selection/project-selection.component';
import { PackageDetailsVulnerabilitiesComponent } from '../package-details-vulnerabilities/package-details-vulnerabilities.component';
import { PackageDetailsDependenciesComponent } from '../package-details-dependencies/package-details-dependencies.component';
import { PackageDetailsDeprecationComponent } from '../package-details-deprecation/package-details-deprecation.component';
import { PackageDetailsVersionSelectComponent } from '../package-details-version-select/package-details-version-select.component';

@Component({
  selector: 'app-package-details',
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './package-details.component.html',
  styleUrl: './package-details.component.css',
  imports: [
    LoadingSpinnerComponent,
    FaIconComponent,
    ProjectSelectionComponent,
    PackageDetailsVersionSelectComponent,
    PackageDetailsVulnerabilitiesComponent,
    PackageDetailsDependenciesComponent,
    PackageDetailsDeprecationComponent,
    DatePipe
  ],
})
export class PackageDetailsComponent extends BaseComponent implements OnInit {
  public readonly installLabel = $localize`:@@packageDetails.install.button:Install`;
  public readonly updateLabel = $localize`:@@packageDetails.update.button:Update`;
  public package: PackageRowModel | null = null;
  public isLoading = false;
  public projects: Project[] = [];
  public selectedProjectPaths: string[] = [];
  private currentSelectedPackageId: string | null = null;
  private currentCategory = Category.Browse;
  private readonly numericDateFormatter: Intl.DateTimeFormat;

  public selectedVersion = new FormControl<CatalogEntry | undefined>(undefined, { nonNullable: true });

  public get projectsCount(): number {
    return this.projects.length;
  }

  public get selectedVersionObject(): CatalogEntry | undefined {
    return this.selectedVersion.value;
  }

  public get isSelectedVersionInstalled(): boolean {
    const selectedVersion = this.selectedVersionObject?.version;
    if (!this.package || !selectedVersion) {
      return false;
    }
    if (this.projects.length > 1) {
      const selectedProjects = this.getSelectedProjects();
      return (
        selectedProjects.length > 0 &&
        selectedProjects.every((project) => this.getInstalledVersionForProject(project) === selectedVersion)
      );
    }
    return this.package.isInstalled === true && selectedVersion === this.package.installedVersion;
  }

  public get isUpdateAction(): boolean {
    if (!this.package) {
      return false;
    }
    if (this.projects.length > 1) {
      const selectedVersion = this.selectedVersionObject?.version;
      const selectedProjects = this.getSelectedProjects();
      if (!selectedProjects.length) {
        return this.package.isInstalled;
      }
      if (this.isSelectedVersionInstalled) {
        return true;
      }
      return selectedProjects.some((project) => {
        const installedVersion = this.getInstalledVersionForProject(project);
        return installedVersion !== undefined && installedVersion !== selectedVersion;
      });
    }
    return this.package.isInstalled;
  }

  public get hasProjectSelected(): boolean {
    return this.projects.length <= 1 || this.selectedProjectPaths.length > 0;
  }

  public get isInstallDisabled(): boolean {
    return (
      this.isSelectedVersionInstalled ||
      !this.hasProjectSelected ||
      Boolean(this.package?.isTransitive && !this.package.sourceUrl)
    );
  }

  public get reportAbuseUrl(): string | undefined {
    const packageId = this.package?.id;
    const version = this.selectedVersionObject?.version;
    if (!packageId || !version) {
      return undefined;
    }
    if (this.selectedVersionObject?.licenseUrl.includes('nuget.org')) {
      return `https://www.nuget.org/packages/${encodeURIComponent(packageId)}/${encodeURIComponent(version)}/ReportAbuse`;
    } else {
      return undefined;
    }
  }

  constructor(private readonly packageManager: PackageManagerService, @Inject(LOCALE_ID) locale: string) {
    super();
    this.numericDateFormatter = new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  }

  public formatNumericDate(date: string): string {
    const timestamp = Date.parse(date);
    return Number.isNaN(timestamp) ? '' : this.numericDateFormatter.format(timestamp);
  }

  ngOnInit(): void {
    this.subscriptions.add(this.packageManager.currentProjects.subscribe((projects) => (this.projects = projects)));
    this.subscriptions.add(this.packageManager.selectedProjectPaths.subscribe((paths) => (this.selectedProjectPaths = paths)));
    this.listenForCurrentSelectedPackageId();
    this.listenForCurrentCategory();
    this.listenForCurrentPackage();
  }

  public install(): void {
    this.packageManager.installPackage(this.package, this.selectedVersionObject?.version ?? '', this.isUpdateAction ? 'update' : 'install');
  }

  public uninstall(): void {
    this.packageManager.uninstallPackage(this.package);
  }

  private listenForCurrentPackage(): void {
    this.subscriptions.add(
      this.packageManager.currentSelectedPackage.subscribe((selectedPackage: PackageRowModel | null) => {
        this.package = selectedPackage;
        this.updateLoadingState();
        this.packageManager.prepareProjectSelection(selectedPackage);
        if (this.package) {
          const installedVersion = this.currentCategory === Category.Installed && (this.package.isInstalled || this.package.isTransitive)
            ? this.package.versions?.find((version) => version.version === this.package?.installedVersion)
            : undefined;
          this.selectedVersion.setValue(installedVersion ?? this.package.versions?.[0]);
        }
      })
    );
  }

  private listenForCurrentCategory(): void {
    this.subscriptions.add(
      this.packageManager.currentCategory.subscribe((category: Category) => {
        this.currentCategory = category;
      })
    );
  }

  private listenForCurrentSelectedPackageId(): void {
    this.subscriptions.add(
      this.packageManager.currentSelectedPackageId.subscribe((selectedPackageId: string | null) => {
        this.currentSelectedPackageId = selectedPackageId;
        this.updateLoadingState();
      })
    );
  }

  private updateLoadingState(): void {
    this.isLoading = this.currentSelectedPackageId !== null && this.package === null;
  }

  private getSelectedProjects(): Project[] {
    return this.projects.filter((project) => this.selectedProjectPaths.includes(project.fsPath));
  }

  private getInstalledVersionForProject(project: Project): string | undefined {
    const packageId = this.package?.id.toLowerCase();
    if (!packageId) {
      return undefined;
    }
    return project.packages.find((installedPackage) => installedPackage.id.toLowerCase() === packageId)?.version;
  }
}
