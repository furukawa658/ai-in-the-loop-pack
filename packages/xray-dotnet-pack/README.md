[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-dotnet-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-dotnet-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-dotnet-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-dotnet-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![xray-dotnet-pack feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/xray-dotnet-pack/media/xray-dotnet-pack.jpg)

# X-RAY .NET Pack

**For AI agents that generate, review, and safely repair C#, ASP.NET Core, and Blazor projects.**

Install the CSHARP-X-RAY and BLAZOR-X-RAY extensions with one Marketplace entry. The pack covers backend C# structure, dependency injection, ASP.NET Core, EF Core, IIS configuration, and Blazor component topology without installing unrelated language scanners.

## Quick Start

1. Install `ShunsukeF.xray-dotnet-pack` in VS Code and approve its MCP servers.
2. Open a C# or Blazor project.
3. Ask the agent to map the project, scan the relevant slice, apply only allowed repairs, and rescan.

```text
Inspect this .NET change, scan the affected C# and Blazor files,
apply only deterministic fixes, rerun the focused checks, and report residual risks.
```

## Included Extensions

| Extension | Input | AI-agent role |
| --- | --- | --- |
| [CSHARP-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | `.cs`, `.csproj`, `web.config` | C#, ASP.NET Core, EF Core, IIS, and DI diagnostics |
| [BLAZOR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | `.razor`, `.razor.cs`, `.razor.css`, `Program.cs` | Topology, impact analysis, scan, repair, and scaffold |

## Keep Language Packs Separate

Java, Python, and Rust X-RAY remain standalone extension installs because each language has a different toolchain and user workflow. Choose the [AI-IN-THE-LOOP Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) only when the agent needs all X-RAY families.

- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-dotnet-pack&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
