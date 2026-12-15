import { Project } from '../../shared/models/project';
import {
  InstallMessage,
  InstallPackagesMessage,
  OpenNuGetConfigPageMessage,
  UninstallMessage,
} from '../../shared/models/ui-message';
import { PackageRowModel } from '../models/package-row-model';
import { resolveInstallTargetPaths } from './installed-package-index';
import { VscodeService } from './vscode.service';

export interface PackageOperationContext {
  currentProject: Project | null;
  projects: Project[];
  selectedProjectPaths: string[];
}

export class PackageCommandDispatcher {
  public constructor(private readonly vscodeService: VscodeService) {}

  public loadProject(): void {
    this.vscodeService.postMessage({ command: 'load-project' });
  }

  public installPackage(
    context: PackageOperationContext,
    packageToInstall: PackageRowModel,
    version?: string,
    operation?: 'install' | 'update'
  ): void {
    const targetVersion = version ?? packageToInstall.version;
    const targetProjectPaths = resolveInstallTargetPaths(
      context.projects,
      context.selectedProjectPaths,
      packageToInstall.id,
      targetVersion
    );
    this.vscodeService.postMessage(
      this.createInstallMessage(context, packageToInstall, version, targetProjectPaths, operation)
    );
  }

  public installPackages(context: PackageOperationContext, packagesToInstall: PackageRowModel[]): void {
    if (packagesToInstall.length <= 0) {
      return;
    }
    const packages = packagesToInstall.map((item) =>
      this.createInstallMessage(
        context,
        item,
        undefined,
        item.installedProjectPaths ?? [],
        item.isOutdated ? 'update' : 'install'
      )
    );
    this.vscodeService.postMessage({ command: 'add-packages', packages } as InstallPackagesMessage);
  }

  public uninstallPackage(context: PackageOperationContext, packageToUninstall: PackageRowModel): void {
    this.vscodeService.postMessage({
      command: 'remove-package',
      projectName: context.currentProject?.fsPath,
      packageId: packageToUninstall.id,
      projectPaths: context.projects.length > 1 ? context.selectedProjectPaths : undefined,
    } as UninstallMessage);
  }

  public cancelPackageOperation(): void {
    this.vscodeService.postMessage({ command: 'cancel-package-operation' });
  }

  public openNuGetConfig(): void {
    this.vscodeService.postMessage({ command: 'open-nuget-config-page' } as OpenNuGetConfigPageMessage);
  }

  private createInstallMessage(
    context: PackageOperationContext,
    packageToInstall: PackageRowModel,
    version?: string,
    projectPaths?: string[],
    operation?: 'install' | 'update'
  ): InstallMessage {
    if (!context.currentProject) {
      throw new Error('Current project cannot be undefined');
    }
    const defaultProjectPaths = context.projects.length > 1 ? context.selectedProjectPaths : undefined;
    return {
      command: 'add-package',
      projectName: context.currentProject.fsPath,
      packageId: packageToInstall.id,
      packageVersion: version ?? packageToInstall.version,
      packageSourceUrl: packageToInstall.sourceUrl,
      projectPaths: projectPaths ?? defaultProjectPaths,
      operation: operation ?? (packageToInstall.isOutdated ? 'update' : 'install'),
    };
  }
}
