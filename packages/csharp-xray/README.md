[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.csharp-xray-analyzer.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE.txt)

![CSHARP-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/csharp-xray/media/readme/csharp-xray-analyzer-demo.gif)

CSHARP-X-RAY finds runtime-prone C#, EF Core, DI, and IIS patterns before deployment.

# CSHARP-X-RAY

For developers and AI agents editing C#, ASP.NET Core, EF Core, and IIS applications, CSHARP-X-RAY detects source patterns that compile but can fail at request time, under load, or only after deployment.

It returns deterministic findings through VS Code Problems, CLI, and MCP. Repair is limited to transformations with a mechanically clear result; DI, transaction, and hosting design decisions remain diagnostics for an agent or developer to review.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Quick Start

1. Install it: `ext install ShunsukeF.csharp-xray-analyzer`.
2. Open a `.cs`, `.csproj`, or `web.config` file.
3. Run **CSHARP-X-RAY: Scan Active File**, review **Problems**, and use a listed Quick Fix or **Apply Safe Repairs**.
4. Run **CSHARP-X-RAY: Scan Project** for cross-file DI checks.

## Detection Rules

| Rule | Severity | Detects | Bounded repair |
| --- | --- | --- | --- |
| `CS-001` | Error | `.Result`, `.Wait()`, `GetAwaiter().GetResult()` | Converts recognized synchronous waits to `await` and promotes the enclosing method or Minimal API lambda |
| `CS-002` | Warning | EF Core materialization before `Where`, `OrderBy`, `Count`, or similar operations | Guidance only |
| `CS-003` | Error | Singleton factory resolving a scoped `DbContext` directly | Guidance only |
| `CS-004` | Warning | Direct `new HttpClient()` | Guidance to inject `IHttpClientFactory` |
| `CS-005` | Error | Interpolated `FromSqlRaw` or `ExecuteSqlRaw` calls | Uses the EF Core interpolated API |
| `CS-006` | Warning | Undisposed connection or stream declarations | Adds a `using` declaration |
| `CS-007` | Warning | Missing active `CancellationToken` on common EF Core async calls | Passes the existing token |
| `CS-008` | Warning | Nullable disabled in `.csproj` or compiler warnings suppressed with `#pragma` | Enables nullable in `.csproj`; source pragmas require a manual fix |
| `CS-009` | Warning | `decimal` entity properties without explicit precision | Guidance only |
| `CS-010` | Warning | Read-only Minimal API queries without `AsNoTracking()` | Inserts `AsNoTracking()` in recognized queries |
| `CS-011` | Warning | Multiple `SaveChangesAsync()` calls without an explicit transaction | Guidance only |
| `CS-012` | Error | `FindAsync(id, cancellationToken)` overload ambiguity | Uses `FindAsync(new object?[] { id }, cancellationToken)` |
| `CS-013` | Error | Complex request DTO in a Minimal API `MapGet` without binding metadata | Guidance to use `[AsParameters]` or `[FromQuery]` |
| `CS-014` | Error | Mutating Minimal API route without an authorization declaration | Adds `RequireAuthorization()` unless the route is explicitly public or inherited through a group |
| `CS-015` | Error | Exception text or stack trace returned to an HTTP client | Returns `Results.Problem(statusCode: 500)` |
| `CS-016` | Error | Relative file-write path that can depend on the IIS working directory | Resolves the path with `Path.GetTempPath()` |
| `CS-017` | Warning | Mutable static collection state in a request-serving process | Guidance to use scoped, cache, or durable state |
| `CS-018` | Warning | Missing IIS in-process declaration or explicit `UseKestrel()` | Guidance only |
| `CS-019` | Error | Singleton dependency graph captures a scoped or transient service | Project-scan guidance with affected service types |
| `CS-020` | Error | Registered service or Minimal API handler requests an unregistered dependency | Project-scan guidance with the missing type |
| `CS-021` | Error | Circular constructor-injection dependency | Project-scan guidance with the detected cycle |

## Repair Guard and Rescan

Repair reads the source, creates a deterministic patch set, prioritizes a broad composed edit over nested overlaps, and applies edits from the end of the file. It then writes once, rescans, and restores the original content if new error findings appear.

Minimal API and method signatures are promoted to `async` only when a safe repair inserted `await`. A repair result includes the before scan, verification scan, applied action descriptions, and guard status.

## Project Scan

The project scanner recursively reads `.cs`, `.csproj`, and `web.config`. It ignores generated and dependency directories including `bin`, `obj`, `.git`, `.vs`, `node_modules`, and `Migrations`.

It extracts DI registrations from `AddSingleton`, `AddScoped`, `AddTransient`, `AddDbContext`, and `AddHttpClient`, then compares them with class constructors, primary constructors, and Minimal API handler parameters.

## VS Code Commands

- `CSHARP-X-RAY: Scan Active File`
- `CSHARP-X-RAY: Scan Project`
- `CSHARP-X-RAY: Apply Safe Repairs`
- `CSHARP-X-RAY: Copy AI Report`
- `CSHARP-X-RAY: Save AI Report`
- `CSHARP-X-RAY: Copy MCP Configuration`

Save-time scanning is enabled by default. Quick Fix is shown only when the finding contains a deterministic source patch.

## CLI

From a built repository checkout or the packaged executable:

```powershell
csharp-xray scan .\src
csharp-xray scan .\src\OrderEndpoints.cs --json .\report.json --fail-on-error
csharp-xray repair .\src\OrderEndpoints.cs
csharp-xray scan-project .\src --json .\project-report.json --fail-on-error
csharp-xray inspect-structure .\src\OrderEndpoints.cs
csharp-xray diff .\before.json .\after.json --fail-on-regressed
```

## MCP Tools

The extension registers a local stdio MCP server and exposes:

- `csx_scan`
- `csx_repair`
- `csx_scan_project`
- `csx_inspect_structure`
- `csx_diff_scans`

Use **Copy MCP Configuration** to obtain a standalone-client configuration. MCP stdout contains JSON-RPC responses only.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `csharpXray.autoScanOnSave` | `true` | Scan changed C# and project files |
| `csharpXray.maxBytes` | `4194304` | Reject a single source file larger than this limit |
| `csharpXray.maxFiles` | `1000` | Limit project discovery work |

## Safety and Limitations

- Scanning is local and does not start `dotnet build`, a compiler, database, IIS, or an external service.
- Static type resolution, generic symbol binding, runtime configuration, provider translations, deployment permissions, and real concurrency behavior are not proven by this scanner.
- DI extraction is deterministic source analysis, not Microsoft.Extensions.DependencyInjection validation.
- The extension requires VS Code `^1.102.0` and is not enabled in untrusted workspaces.
- Static checks complement, but do not replace, compilation, tests, provider integration tests, security review, and production observation.

## Part of AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) installs the X-ray extensions together. Report bugs and request features in [GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues).
