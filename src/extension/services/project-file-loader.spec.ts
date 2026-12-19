import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';
import ProjectFileLoader from './project-file-loader';

describe('ProjectFileLoader', () => {
  it('classifies malformed project XML as a data parsing error', async () => {
    const temporaryFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'nuget-assistant-project-'));
    const projectFilePath = path.join(temporaryFolder, 'project.csproj');
    await fs.writeFile(projectFilePath, '<Project><ItemGroup>');

    try {
      await expect(new ProjectFileLoader().loadProjectAsync(projectFilePath)).rejects.toBeInstanceOf(NuGetDataParsingError);
    } finally {
      await fs.rm(temporaryFolder, { recursive: true, force: true });
    }
  });

  it('loads package versions from the nearest central packages file', async () => {
    const temporaryFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'nuget-assistant-project-'));
    const projectFolder = path.join(temporaryFolder, 'src', 'app');
    const projectFilePath = path.join(projectFolder, 'app.csproj');
    await fs.mkdir(projectFolder, { recursive: true });
    await fs.writeFile(
      path.join(temporaryFolder, 'Directory.Packages.props'),
      '<Project><ItemGroup><PackageVersion Include="Shared.Package" Version="1.0.0" /><PackageVersion Include="Root.Package"><Version>2.0.0</Version></PackageVersion></ItemGroup></Project>'
    );
    await fs.writeFile(
      path.join(projectFolder, 'Directory.Packages.props'),
      '<Project><ItemGroup><PackageVersion Include="shared.package" Version="3.0.0" /><PackageVersion Include="No.Version" /><PackageVersion Version="4.0.0" /></ItemGroup></Project>'
    );
    await fs.writeFile(
      projectFilePath,
      '<Project><ItemGroup><PackageReference Include="Shared.Package" /><PackageReference Include="Root.Package" /><PackageReference Include="No.Version" /><PackageReference Include="Explicit.Package" Version="5.0.0" /></ItemGroup></Project>'
    );

    try {
      const project = await new ProjectFileLoader().loadProjectAsync(projectFilePath);

      expect(project.packages).toEqual([
        { id: 'Shared.Package', version: '3.0.0' },
        { id: 'Root.Package', version: '2.0.0' },
        { id: 'Explicit.Package', version: '5.0.0' },
      ]);
    } finally {
      await fs.rm(temporaryFolder, { recursive: true, force: true });
    }
  });

  it('classifies malformed central packages XML as a data parsing error', async () => {
    const temporaryFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'nuget-assistant-project-'));
    const projectFilePath = path.join(temporaryFolder, 'project.csproj');
    await fs.writeFile(path.join(temporaryFolder, 'Directory.Packages.props'), '<Project><ItemGroup>');
    await fs.writeFile(projectFilePath, '<Project><ItemGroup><PackageReference Include="Example" /></ItemGroup></Project>');

    try {
      await expect(new ProjectFileLoader().loadProjectAsync(projectFilePath)).rejects.toBeInstanceOf(NuGetDataParsingError);
    } finally {
      await fs.rm(temporaryFolder, { recursive: true, force: true });
    }
  });

  it('loads transitive packages from project.assets.json excluding direct, project, auto-referenced, and RID targets', async () => {
    const temporaryFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'nuget-assistant-project-'));
    const projectFilePath = path.join(temporaryFolder, 'App.csproj');
    const objFolder = path.join(temporaryFolder, 'obj');
    await fs.mkdir(objFolder, { recursive: true });
    await fs.writeFile(
      projectFilePath,
      '<Project><ItemGroup><PackageReference Include="TopLevel.Pkg" Version="1.0.0" /></ItemGroup></Project>'
    );
    await fs.writeFile(
      path.join(objFolder, 'project.assets.json'),
      JSON.stringify({
        version: 4,
        targets: {
          'net6.0': {
            'TopLevel.Pkg/1.0.0': { type: 'package' },
            'Transitive.Shared/1.2.0': { type: 'package' },
            'Transitive.Alpha/2.0.0-beta.1': { type: 'package' },
            'Sibling.Project/1.0.0': { type: 'project' },
            'NETStandard.Library/2.0.3': { type: 'package' },
          },
          'net8.0': {
            'TopLevel.Pkg/1.0.0': { type: 'package' },
            'Transitive.Shared/1.5.0': { type: 'package' },
            'Transitive.Alpha/2.0.0': { type: 'package' },
          },
          'net8.0/linux-x64': {
            'runtime.linux-x64.OnlyRid/8.0.0': { type: 'package' },
          },
        },
        project: {
          frameworks: {
            'net6.0': {
              dependencies: {
                'NETStandard.Library': { target: 'Package', autoReferenced: true },
                'TopLevel.Pkg': { target: 'Package', version: '[1.0.0, )' },
              },
            },
          },
        },
      })
    );

    try {
      const project = await new ProjectFileLoader().loadProjectAsync(projectFilePath);

      expect(project.packages).toEqual([{ id: 'TopLevel.Pkg', version: '1.0.0' }]);
      expect(project.transitivePackages).toEqual([
        { id: 'Transitive.Alpha', version: '2.0.0' },
        { id: 'Transitive.Shared', version: '1.5.0' },
      ]);
    } finally {
      await fs.rm(temporaryFolder, { recursive: true, force: true });
    }
  });

  it('returns empty transitive packages when project.assets.json is missing or invalid JSON', async () => {
    const temporaryFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'nuget-assistant-project-'));
    const projectFilePath = path.join(temporaryFolder, 'App.csproj');
    const objFolder = path.join(temporaryFolder, 'obj');
    await fs.writeFile(
      projectFilePath,
      '<Project><ItemGroup><PackageReference Include="TopLevel.Pkg" Version="1.0.0" /></ItemGroup></Project>'
    );

    try {
      const withoutAssets = await new ProjectFileLoader().loadProjectAsync(projectFilePath);
      expect(withoutAssets.transitivePackages).toEqual([]);

      await fs.mkdir(objFolder, { recursive: true });
      await fs.writeFile(path.join(objFolder, 'project.assets.json'), '{ invalid json');

      const withInvalidAssets = await new ProjectFileLoader().loadProjectAsync(projectFilePath);
      expect(withInvalidAssets.transitivePackages).toEqual([]);
    } finally {
      await fs.rm(temporaryFolder, { recursive: true, force: true });
    }
  });

  it('prefers VersionOverride attribute and child element over Version and central PackageVersion', async () => {
    const temporaryFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'nuget-assistant-project-'));
    const projectFilePath = path.join(temporaryFolder, 'App.csproj');
    await fs.writeFile(
      path.join(temporaryFolder, 'Directory.Packages.props'),
      '<Project><ItemGroup><PackageVersion Include="Attr.Package" Version="1.0.0" /><PackageVersion Include="Elem.Package" Version="1.0.0" /><PackageVersion Include="CentralOnly.Package" Version="1.0.0" /></ItemGroup></Project>'
    );
    await fs.writeFile(
      projectFilePath,
      [
        '<Project><ItemGroup>',
        '<PackageReference Include="Attr.Package" Version="2.0.0" VersionOverride="3.0.0" />',
        '<PackageReference Include="Elem.Package" Version="2.0.0"><Version>2.5.0</Version><VersionOverride>4.0.0</VersionOverride></PackageReference>',
        '<PackageReference Include="CentralOnly.Package" />',
        '</ItemGroup></Project>',
      ].join('')
    );

    try {
      const project = await new ProjectFileLoader().loadProjectAsync(projectFilePath);

      expect(project.packages).toEqual([
        { id: 'Attr.Package', version: '3.0.0' },
        { id: 'Elem.Package', version: '4.0.0' },
        { id: 'CentralOnly.Package', version: '1.0.0' },
      ]);
    } finally {
      await fs.rm(temporaryFolder, { recursive: true, force: true });
    }
  });
});
