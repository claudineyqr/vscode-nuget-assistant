# Configuration and Security

This guide covers NuGet Assistant settings, package source configuration, private feed credentials, and HTTP credential protection. For installation and an overview of the extension, see the [README](../README.md).

**[Extension Settings](#extension-settings)** · **[Package Source Configuration](#package-source-configuration)** · **[Credentials for Private Feeds](#credentials-for-private-feeds)** · **[Credentials over HTTP](#credentials-over-http)**

## Extension Settings

Configure these options in your VS Code User or Workspace settings:

| Setting | Default | Description |
|----------|----------|-------------|
| `nuget-assistant.language` | `auto` | Language used by NuGet Assistant. Options: `auto`, `en`, `pt-BR`, and `zh-CN`. When set to `auto`, the extension follows the VS Code display language and falls back to English when necessary. |
| `nuget-assistant.loggingLevel` | `None` | Controls output channel logging. `None` disables logging, `Error` logs errors only, `Information` logs routine activity, HTTP status codes, and errors, and `Debug` adds detailed HTTP requests and responses, including response bodies up to the configured limit. |
| `nuget-assistant.debugResponseBodyLimitKb` | `32` | Maximum response body size, in KiB, written to the output channel when `loggingLevel` is `Debug`. Range: `0`–`5120`. Set to `0` to omit response bodies entirely. |
| `nuget-assistant.allowInsecureHttpCredentials` | `false` | Allows NuGet source credentials to be sent over unencrypted HTTP connections. Enable only for trusted package sources and network environments. |
| `nuget-assistant.packageExecutionMode` | `projectFile` | Defines how package changes are applied: through the .NET CLI (`dotnet`) or by editing project files directly (`projectFile`). |
| `nuget-assistant.showTaskWindow` | `false` | Displays package operation progress in the VS Code Tasks window. |

## Package Source Configuration

NuGet Assistant loads package sources using the same configuration hierarchy as NuGet.

Sources are loaded from the following locations, in order:

### User Configuration

- Windows: `%APPDATA%\NuGet\NuGet.Config`
- macOS/Linux: `~/.nuget/NuGet/NuGet.Config`

### Additional Configuration Files

- Windows: `%APPDATA%\NuGet\config`
- macOS/Linux: `~/.nuget/NuGet/config`

### Project-Level Configuration

- `NuGet.Config` files located in the project directory and any parent directories.

### Managing Configuration Files

You can manage user-level and additional NuGet configuration files directly inside VS Code through the **NuGet Assistant: Manage NuGet Configurations** tab. Open it from the Command Palette or by selecting the gear button next to the package source selector.

- **Full source management**: Add, edit, rename, reorder (using the up/down arrows), enable, disable, or remove package sources. The configuration editor accepts `https://`, `http://`, `file://`, and local directory entries; package search in NuGet Assistant queries HTTP/HTTPS NuGet V2 and V3 feeds.
- **Credential management**: Add, update, or remove credentials for private feeds using NuGet's `ClearTextPassword` format. Saved passwords load masked by default with a toggle to show or hide them.
- **Safe XML editing**: Changes are written only to the selected configuration file while preserving comments, attributes, and unrelated configuration sections.
- **Automatic file creation**: If the user `NuGet.Config` file does not exist yet, it is created automatically when you save.
- **Safe editing flow**: Use **Cancel** to discard unsaved edits and reload the file from disk, and receive a confirmation prompt before switching files with unsaved changes.
- **Live synchronization**: Saving changes in **NuGet Assistant: Manage NuGet Configurations**, or saving a `NuGet.Config` file directly in VS Code, automatically refreshes the package source list in all open NuGet Assistant tabs.

### Example

The following configuration demonstrates how to register public and private package feeds:

```xml
<configuration>
  <packageSources>
    <add key="NuGet.org" value="https://api.nuget.org/v3/index.json" />
    <add key="Private" value="https://nuget.example.com/v3/index.json" />
    <add key="GitHub" value="https://nuget.pkg.github.com/NAMESPACE/index.json" />
  </packageSources>
</configuration>
```

## Credentials for Private Feeds

To enable package searches against authenticated feeds, specify credentials under `packageSourceCredentials`:

```xml
<packageSourceCredentials>
  <Private>
    <add key="Username" value="<YOUR-USERNAME>" />
    <add key="ClearTextPassword" value="<YOUR-PASSWORD>" />
  </Private>
  <GitHub>
    <add key="Username" value="<YOUR-GITHUB-USERNAME>" />
    <add key="ClearTextPassword" value="<YOUR-TOKEN>" />
  </GitHub>
</packageSourceCredentials>
```

> [!NOTE]
> NuGet Assistant currently supports only the `ClearTextPassword` credential format. Encrypted `Password` entries are ignored.

### Using Environment Variables

To avoid storing credentials directly in configuration files, reference environment variables using NuGet's `%NAME%` syntax:

```xml
<packageSourceCredentials>
  <Private>
    <add key="Username" value="%YOUR_USERNAME%" />
    <add key="ClearTextPassword" value="%YOUR_PASSWORD%" />
  </Private>
</packageSourceCredentials>
```

NuGet resolves these variables on Windows, macOS, and Linux.

If an environment variable is not defined, NuGet leaves the placeholder unchanged rather than replacing it with an empty value.

## Credentials over HTTP

By default, NuGet Assistant blocks HTTP requests that would send credentials defined in `packageSourceCredentials`.

HTTPS requests are not affected, and HTTP requests that do not contain credentials continue to work normally.

To allow credentials to be sent over HTTP, enable the following setting:

```json
{
  "nuget-assistant.allowInsecureHttpCredentials": true
}
```

> [!WARNING]
> HTTP connections are not encrypted. Enabling `nuget-assistant.allowInsecureHttpCredentials` may expose credentials to anyone with access to the network traffic. Enable this option only for trusted package sources and trusted network environments.
