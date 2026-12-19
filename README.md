# NuGet Assistant

[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/claudineyqr.nuget-assistant.svg?style=flat&color=0D4C81)](https://marketplace.visualstudio.com/items?itemName=claudineyqr.nuget-assistant)
[![Open VSX](https://img.shields.io/open-vsx/v/claudineyqr/nuget-assistant?label=Open%20VSX&style=flat&color=0D4C81)](https://open-vsx.org/extension/claudineyqr/nuget-assistant)
[![License: AGPL-3.0](https://img.shields.io/github/license/claudineyqr/vscode-nuget-assistant)](LICENSE)

**A visual NuGet package manager for .NET projects and solutions in VS Code and Open VSX-compatible editors.**

Search, install, update, and remove packages without leaving your editor. Includes built-in support for Central Package Management (CPM), transitive packages, private feeds, visual `NuGet.Config` editing, and vulnerability alerts.

**[Install from Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=claudineyqr.nuget-assistant)** · **[Install from Open VSX](https://open-vsx.org/extension/claudineyqr/nuget-assistant)** · **[Configuration & Security Guide](docs/configuration.md)**

## See It in Action

### Manage Packages in a Project

Search a single feed or all configured feeds, pick any version (including prereleases), review vulnerabilities and deprecation notices, and install, update, or uninstall packages.

![Managing NuGet packages in a .NET project with NuGet Assistant](docs/instructions/manage-project-packages.webp)

### Manage Packages Across a Solution

Review top-level and transitive packages across an entire solution, select target projects, and update multiple packages at once.

![Managing NuGet packages across a .NET solution with NuGet Assistant](docs/instructions/manage-solution-packages.webp)

### Configure NuGet Feeds Visually

Add, edit, reorder, enable, disable, or remove package sources and manage private feed credentials without editing XML by hand. Saving refreshes the source list automatically across all open NuGet Assistant tabs.

![Managing NuGet package sources and credentials with NuGet Assistant](docs/instructions/manage-nuget-configurations.webp)

## Install and Get Started

Install NuGet Assistant from **[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=claudineyqr.nuget-assistant)** or **[Open VSX](https://open-vsx.org/extension/claudineyqr/nuget-assistant)**. You can also open Quick Open in VS Code (`Ctrl+P` on Windows/Linux, `Cmd+P` on macOS) and run:

```text
ext install claudineyqr.nuget-assistant
```

**Requirements:** A compatible .NET SDK installed and available on your system `PATH`, and VS Code `1.82+` (or a compatible Open VSX editor).

Open NuGet Assistant from the Explorer context menu or the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`):

- **Project:** Right-click a `.csproj`, `.fsproj`, or `.vbproj` file and select **NuGet Assistant: Manage Project Packages**, or run the command from the Command Palette.
- **Solution:** Right-click an `.sln` or `.slnx` file and select **NuGet Assistant: Manage Solution Packages**, or run the command from the Command Palette.
- **NuGet configuration:** Run **NuGet Assistant: Manage NuGet Configurations** (no project or solution required), or click the gear icon next to the package source selector.

## Why NuGet Assistant?

- **Full package workflow in one place:** Browse, install, batch-update, and uninstall packages across Browse, Installed, and Updates tabs, searching one feed or all feeds with optional prerelease versions.
- **Built for projects and full solutions:** Manage individual `.csproj`, `.fsproj`, and `.vbproj` projects or coordinate updates across `.sln` and `.slnx` solutions with target project selection.
- **Full dependency visibility:** Show transitive packages alongside top-level references so you can see every dependency your projects and solutions pull in.
- **Central Package Management (CPM):** Automatically detects `Directory.Packages.props` so you can add, update, and remove centrally managed package versions without editing XML by hand.
- **Ship safer dependencies:** Filter directly to vulnerable packages, review severity levels and security advisories, spot deprecated packages with suggested replacements, and inspect verified ID prefixes, licenses, and dependencies before updating.
- **Works with public and private feeds:** Connect to NuGet V2 and V3 feeds, including NuGet.org, Azure Artifacts, GitHub Packages, and private feeds, and edit `NuGet.Config` files visually.
- **Flexible and safe by default:** Apply changes with the .NET CLI (`dotnet`) or direct project file editing, with automatic rollback if `dotnet restore` fails.
- **Integrated editor experience:** Works on Windows, macOS, and Linux, adapts to light, dark, and high-contrast themes, and supports English, Brazilian Portuguese, and Simplified Chinese languages.

## Configuration and Security

NuGet Assistant follows NuGet's configuration hierarchy and lets you edit user-level and additional `NuGet.Config` files visually. Stored private feed passwords are masked by default, environment variables (`%NAME%`) are supported, and requests that would send credentials over unencrypted HTTP are blocked unless explicitly allowed.

Read the **[Configuration and Security Guide](docs/configuration.md)** for full details:

- [Extension Settings](docs/configuration.md#extension-settings)
- [Package Source Configuration](docs/configuration.md#package-source-configuration)
- [Credentials for Private Feeds](docs/configuration.md#credentials-for-private-feeds)
- [Credentials over HTTP](docs/configuration.md#credentials-over-http)

## Support and Feedback

If NuGet Assistant saves you time, **[star the project on GitHub](https://github.com/claudineyqr/vscode-nuget-assistant)** and leave a review on **[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=claudineyqr.nuget-assistant&ssr=false#review-details)** or **[Open VSX](https://open-vsx.org/extension/claudineyqr/nuget-assistant/reviews)**. Your feedback helps other .NET developers discover the extension.

- [Report a bug or request a feature](https://github.com/claudineyqr/vscode-nuget-assistant/issues)
- [Browse the source code](https://github.com/claudineyqr/vscode-nuget-assistant)
- [Read the release notes](https://github.com/claudineyqr/vscode-nuget-assistant/releases)

NuGet Assistant is free and open source under the [AGPL-3.0 license](LICENSE).
