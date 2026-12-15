import { Injectable } from '@angular/core';
import { BehaviorSubject, Subject, Subscription } from 'rxjs';
import { PackageOperationStatus } from '../../shared/models/extension-message';
import { PackageSource } from '../../shared/models/package-source';
import { Project, ProjectSet } from '../../shared/models/project';
import { Category } from '../models/category';
import { ALL_PACKAGE_SOURCES } from '../models/constants';
import { PackageRowModel } from '../models/package-row-model';
import {
  applyInstalledInformation,
  buildPackageIndexSnapshot,
  createSolutionProjectSummary,
  resolveSelectedProjectPaths,
} from './installed-package-index';
import { NuGetApiService } from './nuget-api.service';
import { PackageCommandDispatcher, PackageOperationContext } from './package-command-dispatcher';
import { PackageQueryExecutor } from './package-query-executor';
import { VscodeService } from './vscode.service';

@Injectable({
  providedIn: 'root',
})
export class PackageManagerService {
  private readonly _packageSearchRequested = new Subject<string>();
  public readonly packageSearchRequested = this._packageSearchRequested.asObservable();

  private readonly _currentSources = new BehaviorSubject<PackageSource[]>([]);
  public readonly currentSources = this._currentSources.asObservable();

  private readonly _currentCategory = new BehaviorSubject<Category>(Category.Browse);
  public readonly currentCategory = this._currentCategory.asObservable();

  private readonly _currentProject = new BehaviorSubject<Project | null>(null);
  public readonly currentProject = this._currentProject.asObservable();

  private readonly _currentProjects = new BehaviorSubject<Project[]>([]);
  public readonly currentProjects = this._currentProjects.asObservable();

  private readonly _isSolutionMode = new BehaviorSubject<boolean>(false);
  public readonly isSolutionMode = this._isSolutionMode.asObservable();

  private readonly _selectedProjectPaths = new BehaviorSubject<string[]>([]);
  public readonly selectedProjectPaths = this._selectedProjectPaths.asObservable();

  private readonly _currentPackages = new BehaviorSubject<PackageRowModel[] | null>(null);
  public readonly currentPackages = this._currentPackages.asObservable();

  private readonly _currentSelectedPackage = new BehaviorSubject<PackageRowModel | null>(null);
  public readonly currentSelectedPackage = this._currentSelectedPackage.asObservable();

  private readonly _currentSelectedPackageId = new BehaviorSubject<string | null>(null);
  public readonly currentSelectedPackageId = this._currentSelectedPackageId.asObservable();

  private readonly _currentSelectedPackageSourceUrl = new BehaviorSubject<string | null>(null);
  public readonly currentSelectedPackageSourceUrl = this._currentSelectedPackageSourceUrl.asObservable();

  private readonly _currentPackageOperation = new BehaviorSubject<PackageOperationStatus | null>(null);
  public readonly currentPackageOperation = this._currentPackageOperation.asObservable();

  private readonly _showTransitivePackages = new BehaviorSubject<boolean>(false);
  public readonly showTransitivePackages = this._showTransitivePackages.asObservable();

  private readonly queryExecutor: PackageQueryExecutor;
  private readonly commandDispatcher: PackageCommandDispatcher;

  private _preferredSourceUrl: string | undefined;
  private showOnlyVulnerable = false;
  private _currentSource: PackageSource | undefined;
  private _currentQuery = '';
  private _currentPrerelease = false;
  private activeSearchSubscription: Subscription | undefined;
  private activeSelectedPackageSubscription: Subscription | undefined;

  public get preferredSourceUrl(): string | undefined {
    return this._preferredSourceUrl;
  }

  constructor(nugetService: NuGetApiService, vscodeService: VscodeService) {
    this.queryExecutor = new PackageQueryExecutor(nugetService);
    this.commandDispatcher = new PackageCommandDispatcher(vscodeService);
    this.commandDispatcher.loadProject();
  }

  public requestPackageSearch(packageId: string): void {
    this.changeCurrentCategory(Category.Browse);
    this._packageSearchRequested.next(`packageid:${packageId}`);
  }

  public queryForPackages(query: string, prerelease: boolean, source: PackageSource, preserveCurrentPackages = false): void {
    this.cancelOngoingRequests();
    this.clearSelectedPackage();
    if (!preserveCurrentPackages) {
      this._currentPackages.next(null);
    }

    this._currentSource = source;
    this._currentQuery = query;
    this._currentPrerelease = prerelease;

    const query$ = this.queryExecutor.executeQuery({
      category: this._currentCategory.value,
      query,
      prerelease,
      source,
      configuredSources: this._currentSources.value,
      projects: this._currentProjects.value,
      showTransitive: this._showTransitivePackages.value,
      showOnlyVulnerable: this.showOnlyVulnerable,
    });
    this.activeSearchSubscription = query$.subscribe({
      next: (rows) => this._currentPackages.next(rows),
      error: () => this._currentPackages.next([]),
    });
  }

  public refreshCurrentPackages(preserveCurrentPackages = false): void {
    if (this._currentSource) {
      this.queryForPackages(this._currentQuery, this._currentPrerelease, this._currentSource, preserveCurrentPackages);
    }
  }

  public changeCurrentProject(project: Project): void {
    this._isSolutionMode.next(false);
    this._currentProject.next(project);
    this._currentProjects.next([project]);
    this._selectedProjectPaths.next([project.fsPath]);

    const currentPackages = this._currentPackages.value;
    if (currentPackages && (project.packages.length > 0 || (project.transitivePackages?.length ?? 0) > 0)) {
      this.refreshInstalledInformationForCurrentPackages(currentPackages);
    }
  }

  public changeCurrentProjectSet(projectSet: ProjectSet): void {
    this._isSolutionMode.next(true);
    const availablePaths = new Set(projectSet.projects.map((project) => project.fsPath));
    const selectedPaths = this._selectedProjectPaths.value.filter((projectPath) => availablePaths.has(projectPath));

    this._currentProjects.next(projectSet.projects);
    this._currentProject.next(createSolutionProjectSummary(projectSet));
    this._selectedProjectPaths.next(selectedPaths);

    const currentPackages = this._currentPackages.value;
    if (currentPackages) {
      this.refreshInstalledInformationForCurrentPackages(currentPackages);
    }
  }

  public prepareProjectSelection(packageToChange: PackageRowModel | null): void {
    this._selectedProjectPaths.next(resolveSelectedProjectPaths(this._currentProjects.value, packageToChange));
  }

  public setSelectedProjectPaths(projectPaths: string[]): void {
    this._selectedProjectPaths.next(projectPaths);
  }

  public changeCurrentSources(sources: PackageSource[], selectedSourceUrl?: string): void {
    this._preferredSourceUrl = selectedSourceUrl;
    this._currentSources.next(sources);
  }

  public changeCurrentSelectedPackage(selectedPackage: PackageRowModel | null): void {
    this.activeSelectedPackageSubscription?.unsubscribe();
    this.activeSelectedPackageSubscription = undefined;
    this._currentSelectedPackageId.next(selectedPackage?.id ?? null);
    this._currentSelectedPackageSourceUrl.next(selectedPackage?.sourceUrl ?? null);
    this._currentSelectedPackage.next(null);

    if (selectedPackage == null || selectedPackage.versions !== undefined) {
      this._currentSelectedPackage.next(selectedPackage);
      return;
    }

    const source = this.resolvePackageDetailsSource(selectedPackage);
    if (!source) {
      return;
    }

    this.activeSelectedPackageSubscription = this.queryExecutor
      .loadPackageVersions(selectedPackage, source, this._currentPrerelease)
      .subscribe({
        next: (versions) => {
          if (!this.isStillSelected(selectedPackage)) {
            return;
          }
          selectedPackage.versions = versions;
          this._currentSelectedPackage.next(selectedPackage);
        },
        error: () => {
          if (this.isStillSelected(selectedPackage)) {
            this._currentSelectedPackageId.next(null);
            this._currentSelectedPackageSourceUrl.next(null);
          }
        },
      });
  }

  public cancelOngoingRequests(): void {
    this.activeSearchSubscription?.unsubscribe();
    this.activeSearchSubscription = undefined;
    this.activeSelectedPackageSubscription?.unsubscribe();
    this.activeSelectedPackageSubscription = undefined;
  }

  public changeCurrentCategory(category: Category): void {
    this._currentCategory.next(category);
  }

  public changeShowOnlyVulnerable(showOnlyVulnerable: boolean): void {
    this.showOnlyVulnerable = showOnlyVulnerable;
  }

  public changeShowTransitive(showTransitive: boolean): void {
    this._showTransitivePackages.next(showTransitive);
  }

  public installPackage(packageToInstall: PackageRowModel | null, version?: string, operation?: 'install' | 'update'): void {
    if (packageToInstall === null) {
      return;
    }
    this.commandDispatcher.installPackage(this.getOperationContext(), packageToInstall, version, operation);
  }

  public installPackages(packagesToInstall: PackageRowModel[]): void {
    this.commandDispatcher.installPackages(this.getOperationContext(), packagesToInstall);
  }

  public uninstallPackage(packageToUninstall: PackageRowModel | null): void {
    if (packageToUninstall === null) {
      return;
    }
    this.prepareProjectSelection(packageToUninstall);
    this.commandDispatcher.uninstallPackage(this.getOperationContext(), packageToUninstall);
  }

  public changeCurrentPackageOperation(operation: PackageOperationStatus | null): void {
    this._currentPackageOperation.next(operation);
  }

  public cancelCurrentPackageOperation(): void {
    this.commandDispatcher.cancelPackageOperation();
  }

  public openNuGetConfig(): void {
    this.commandDispatcher.openNuGetConfig();
  }

  private clearSelectedPackage(): void {
    this._currentSelectedPackage.next(null);
    this._currentSelectedPackageId.next(null);
    this._currentSelectedPackageSourceUrl.next(null);
  }

  private resolvePackageDetailsSource(selectedPackage: PackageRowModel): PackageSource | undefined {
    if (!this._currentSource) {
      return undefined;
    }
    if (this._currentSource === ALL_PACKAGE_SOURCES) {
      return this._currentSources.value.find((candidate) => candidate.url === selectedPackage.sourceUrl);
    }
    return this._currentSource;
  }

  private isStillSelected(candidate: PackageRowModel): boolean {
    return (
      this._currentSelectedPackageId.value === candidate.id &&
      this._currentSelectedPackageSourceUrl.value === candidate.sourceUrl
    );
  }

  private refreshInstalledInformationForCurrentPackages(packageRowModels: PackageRowModel[]): void {
    const includeTransitive = this._currentCategory.value === Category.Installed && this._showTransitivePackages.value;
    const snapshot = buildPackageIndexSnapshot(this._currentProjects.value, includeTransitive);
    applyInstalledInformation(packageRowModels, snapshot);
  }

  private getOperationContext(): PackageOperationContext {
    return {
      currentProject: this._currentProject.value,
      projects: this._currentProjects.value,
      selectedProjectPaths: this._selectedProjectPaths.value,
    };
  }
}
