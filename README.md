# NuGet Assistant

[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/claudineyqr.nuget-assistant.svg?color=blue)](https://marketplace.visualstudio.com/items?itemName=claudineyqr.nuget-assistant)
[![Open VSX](https://img.shields.io/open-vsx/v/claudineyqr/nuget-assistant?label=Open%20VSX)](https://open-vsx.org/extension/claudineyqr/nuget-assistant)
[![License: AGPL-3.0](https://img.shields.io/github/license/claudineyqr/vscode-nuget-assistant)](LICENSE)

**A visual NuGet package manager for .NET in VS Code and Open VSX-compatible editors.**

Search, install, update, and remove packages across projects and solutions—with Central Package Management (CPM), private feeds, `NuGet.Config` editing, and vulnerability insights built in.

**[Install from Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=claudineyqr.nuget-assistant)** · **[Install from Open VSX](https://open-vsx.org/extension/claudineyqr/nuget-assistant)** · **[View configuration guide](docs/configuration.md)**

## Install and Get Started

Install NuGet Assistant from either marketplace, or open VS Code Quick Open (`Ctrl+P`) and run:

```text
ext install claudineyqr.nuget-assistant
```

NuGet Assistant requires a compatible .NET SDK, installed and available in your system `PATH`, to perform package operations.

Then choose an entry point:

- **Project:** right-click a `.csproj`, `.fsproj`, or `.vbproj` file and select **NuGet Assistant: Manage Project Packages**.
- **Solution:** right-click an `.sln` or `.slnx` file and select **NuGet Assistant: Manage Solution Packages**.
- **NuGet configurations:** run **NuGet Assistant: Manage NuGet Configurations** from the Command Palette—no project or solution is required.

## See It in Action

### Manage packages in a project

Search all configured feeds, choose any available version, review package details, and install, update, or remove packages without leaving your editor.

![Managing NuGet packages in a .NET project with NuGet Assistant](docs/instructions/manage-project-packages.webp)

### Manage packages across a solution

Review and update packages across an entire solution, select target projects, and apply changes to multiple packages at once.

![Managing NuGet packages across a .NET solution with NuGet Assistant](docs/instructions/manage-solution-packages.webp)

### Configure NuGet feeds visually

Add, edit, reorder, enable, disable, or remove package sources and manage private feed credentials without manually editing XML. Saved changes synchronize automatically across open NuGet Assistant tabs.

![Managing NuGet package sources and credentials with NuGet Assistant](docs/instructions/manage-nuget-configurations.webp)

## Why NuGet Assistant?

- **Complete package workflow:** search one feed or all feeds, install any available version, update multiple packages, and uninstall packages.
- **Project and solution support:** manage `.csproj`, `.fsproj`, and `.vbproj` projects individually or through `.sln` and `.slnx` solutions.
- **Central Package Management:** add, update, and remove references managed through `Directory.Packages.props`, with automatic CPM detection.
- **Public and private feeds:** use NuGet V2 and V3 sources, including NuGet.org, Azure Artifacts, GitHub Packages, and compatible private feeds.
- **Informed package decisions:** inspect descriptions, licenses, dependencies, known vulnerabilities, and security advisories before changing packages.
- **Flexible package operations:** apply changes through the .NET CLI (`dotnet`) or by editing project files directly.
- **Integrated editor experience:** works on Windows, macOS, and Linux; adapts to light, dark, and high-contrast themes; and supports English, Brazilian Portuguese, and Simplified Chinese.

## Command Palette

Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and search for `NuGet Assistant`:

- **NuGet Assistant: Manage Project Packages**
- **NuGet Assistant: Manage Solution Packages**
- **NuGet Assistant: Manage NuGet Configurations**

## Configuration and Security

NuGet Assistant follows NuGet's configuration hierarchy and provides a visual editor for user-level and additional `NuGet.Config` files. Private feed passwords are masked by default, environment variables are supported, and requests that would send credentials over unencrypted HTTP are blocked unless explicitly allowed.

See the [configuration and security guide](docs/configuration.md) for the complete settings reference, configuration file locations, private feed examples, environment variables, and HTTP credential protection.

## Support and Feedback

If NuGet Assistant saves you time, **[star the project on GitHub](https://github.com/claudineyqr/vscode-nuget-assistant)** and leave a review on **[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=claudineyqr.nuget-assistant&ssr=false#review-details)** or **[Open VSX](https://open-vsx.org/extension/claudineyqr/nuget-assistant/reviews)**. Your feedback helps other .NET developers discover the extension.

- [Report a bug or request a feature](https://github.com/claudineyqr/vscode-nuget-assistant/issues)
- [Browse source code and releases](https://github.com/claudineyqr/vscode-nuget-assistant)
- [Read the release notes](https://github.com/claudineyqr/vscode-nuget-assistant/releases)

NuGet Assistant is free and open source under the [AGPL-3.0 license](LICENSE).
