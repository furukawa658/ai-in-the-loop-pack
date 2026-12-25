# Changelog

## 0.2.1 - 2026-12-25

- Added MCP Registry ownership metadata for the NuGet MCP tool.
- Added OIDC-based MCP Registry publishing after NuGet publication.

## 0.2.0 - 2026-12-24

- Added Roslyn semantic scanning for sync-over-async, disposable ownership, transaction scopes, and DI graphs.
- Added compile-backed repair rollback, original-byte rollback, and rejection of non-UTF-8 writes.
- Added `verify-change`, SARIF 2.1.0 output, GitHub Code Scanning examples, and `csx_verify_change` MCP support.
- Added the `CSharpXray.Analyzers` NuGet analyzer and `CSharpXray.Roslyn` NuGet MCP tool.
- Added VS Code commands for changed-line verification and SARIF export.
- Removed semantic-changing auto-repairs for authorization and relative file destinations.

## 0.1.1 - 2026-12-07

- Added a feature spotlight GIF to the Marketplace README first view.

## 0.1.0

- Add deterministic `CS-001` through `CS-021` checks for C#, ASP.NET Core, EF Core, and IIS.
- Add safe single-file repairs, project-wide DI validation, CLI, MCP, VS Code diagnostics, and Quick Fix actions.
- Integrate CSHARP-X-RAY into AI-IN-THE-LOOP PACK.
