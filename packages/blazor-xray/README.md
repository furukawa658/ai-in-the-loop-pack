[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.blazor-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) [![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# BLAZOR-X-RAY

For AI coding agents that need deterministic feedback before a .NET 10 Blazor change reaches runtime. BLAZOR-X-RAY scans Razor, code-behind, scoped CSS, and `Program.cs`, returns machine-readable diagnostics, maps component blast radius, and applies bounded repairs with rescan protection.

BLAZOR-X-RAY is part of [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) and uses the shared `@ai-in-the-loop/xray-core` scan result contract.

## Quick Start

1. Install `ShunsukeF.blazor-xray` from the VS Code Marketplace.
2. Open a trusted .NET 10 Blazor workspace.
3. Run `BLAZOR-X-RAY: Scan Project`, or let an agent call `#blazorx_scan`.

The extension contributes diagnostics and quick fixes. AI agents can use the same engine through Language Model Tools or the bundled MCP server.

## AI Agent Loop

The intended loop is:

```text
map or impact -> scaffold -> scan -> bounded heal -> scan again
```

- `blazorx_scan`: deterministic `BLZ-001` through `BLZ-016` diagnostics.
- `blazorx_heal`: bounded edits, stale-state checks, rescan comparison, and rollback.
- `blazorx_map`: routes, render modes, child components, injections, and cascading relationships.
- `blazorx_impact`: direct parents, affected components, and affected routes.
- `blazorx_scaffold`: `.razor`, `.razor.cs`, and `.razor.css` with Bootstrap 5, validation, cancellation, and disposal.

## Rules

| Rule | Detects | Repair policy |
| :--- | :--- | :--- |
| BLZ-001 | Blocking `.Result` / `.Wait()` in lifecycle methods | Promote lifecycle method and replace wait with `await` |
| BLZ-002 | JS interop in initialization lifecycle methods | AI review; move into post-render initialization |
| BLZ-003 | Unconditional render trigger after render | AI review; add a first-render guard or remove the trigger |
| BLZ-004 | Event subscription without disposal | AI review; add unsubscribe and disposal |
| BLZ-005 | `StateHasChanged` from background work | AI review; marshal through the renderer |
| BLZ-006 | Mutation of `[Parameter]` state | AI review; separate local state |
| BLZ-007 | `Value` / `ValueChanged` without `ValueExpression` | Add the expression |
| BLZ-008 | `@foreach` element without `@key` | Add a stable key |
| BLZ-009 | Interactive routable component without `@rendermode` | Insert the configured render mode |
| BLZ-010 | Server-only injection in WASM or Auto components | AI review; move access behind an API |
| BLZ-011 | `EditForm` with both `Model` and `EditContext` | Remove the duplicate attribute |
| BLZ-012 | Missing validation component | Add `DataAnnotationsValidator` |
| BLZ-013 | Injected service missing from `Program.cs` | AI review; report the registration gap |
| BLZ-014 | `MarkupString` XSS boundary | Never auto-repair; require sanitization review |
| BLZ-015 | Scoped CSS that may require `::deep` | AI review; preserve scope intent |
| BLZ-016 | Route constraint and `[Parameter]` type mismatch | AI review; report the exact mismatch |

## CLI

```bash
blazor-xray scan ./MyBlazorApp --fail-on-error
blazor-xray heal ./MyBlazorApp
blazor-xray map ./MyBlazorApp
blazor-xray impact ./MyBlazorApp OrderCard
blazor-xray scaffold ./MyBlazorApp/Components/Pages OrderEdit "/orders/edit/{Id:int}"
blazor-xray diff before.json after.json --fail-on-regressed
blazor-xray --mcp
```

## Settings

- `blazorXray.autoScanOnSave`: scan supported Blazor files after changes. Default: `true`.
- `blazorXray.defaultRenderMode`: render mode inserted by BLZ-009. Default: `InteractiveServer`.
- `blazorXray.maxBytes`: maximum source file size. Default: 4 MiB.
- `blazorXray.maxFiles`: maximum project file count. Default: 1000.

## Safety and Limits

- The scanner reads local `.razor`, `.razor.cs`, `.razor.css`, and `Program.cs` files. It does not upload project source.
- Healing is limited to deterministic edits and rejects stale files, overlapping edits, error regressions, or output expansion outside the guard.
- Project repair snapshots all discovered files before mutation and restores them when the final project scan regresses.
- XSS, server-only dependency boundaries, parameter state ownership, disposal, and ambiguous CSS scope are reported for AI review instead of being blindly rewritten.
- This release performs static and cross-file analysis. It does not inspect runtime `Renderer` state, invoke a live Blazor application, or automate a browser.
- VS Code workspace trust must allow local file processing.

## Support

- [Repository](https://github.com/furukawa658/ai-in-the-loop-pack)
- [Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Changelog](./CHANGELOG.md)
- [License](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
