[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.csharp-xray-analyzer.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE.txt)

![CSHARP-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/csharp-xray/media/readme/csharp-xray-analyzer-demo.gif)

CSHARP-X-RAY combines Roslyn semantic analysis, compile-backed repair safety, Git change verification, and SARIF/MCP output for C# delivery workflows.

# CSHARP-X-RAY

For developers and AI agents editing C#, ASP.NET Core, EF Core, Blazor, and IIS applications, CSHARP-X-RAY detects code that can compile but fail at request time, under load, or only after deployment.

Results are available through VS Code Problems, CLI, MCP, NuGet, and SARIF. Roslyn resolves Task-like values, disposable ownership, registration types, and executable scopes. Repairs remain limited to transformations that can be re-scanned and, when a project is available, compile-checked.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Quick Start

1. Install it: `ext install ShunsukeF.csharp-xray-analyzer`.
2. Open a `.cs`, `.csproj`, or `web.config` file.
3. Run **CSHARP-X-RAY: Scan Active File**, review **Problems**, and use a listed Quick Fix or **Apply Safe Repairs**.
4. Run **CSHARP-X-RAY: Scan Project** for cross-file DI checks.
5. Run **CSHARP-X-RAY: Verify Git Change** to report only findings on changed C# lines.

## Detection Rules

| Rule | Severity | Detects | Bounded repair |
| --- | --- | --- | --- |
| `CS-001` | Error | Roslyn-confirmed synchronous waits on `Task` and `ValueTask` values | Converts recognized waits to `await` and promotes the enclosing method or Minimal API lambda |
| `CS-002` | Warning | EF Core materialization before `Where`, `OrderBy`, `Count`, or similar operations | Guidance only |
| `CS-003` | Error | Singleton factory resolving a scoped `DbContext` directly | Guidance only |
| `CS-004` | Warning | Direct `new HttpClient()` | Guidance to inject `IHttpClientFactory` |
| `CS-005` | Error | Interpolated `FromSqlRaw` or `ExecuteSqlRaw` calls | Uses the EF Core interpolated API |
| `CS-006` | Warning | Owned connection or stream declarations without disposal | Adds `using` only when ownership does not escape and the resource is not already disposed |
| `CS-007` | Warning | Missing active `CancellationToken` on common EF Core async calls | Passes the existing token |
| `CS-008` | Warning | Nullable disabled in `.csproj` or compiler warnings suppressed with `#pragma` | Enables nullable in `.csproj`; source pragmas require a manual fix |
| `CS-009` | Warning | `decimal` entity properties without explicit precision | Guidance only |
| `CS-010` | Warning | Read-only Minimal API queries without `AsNoTracking()` | Inserts `AsNoTracking()` in recognized queries |
| `CS-011` | Warning | Multiple `SaveChangesAsync()` calls in the same Roslyn method, local function, or lambda without an explicit transaction | Guidance only |
| `CS-012` | Error | `FindAsync(id, cancellationToken)` overload ambiguity | Uses `FindAsync(new object?[] { id }, cancellationToken)` |
| `CS-013` | Error | Complex request DTO in a Minimal API `MapGet` without binding metadata | Guidance to use `[AsParameters]` or `[FromQuery]` |
| `CS-014` | Error | Mutating Minimal API route without an authorization declaration | Guidance only because authorization intent is application-specific |
| `CS-015` | Error | Exception text or stack trace returned to an HTTP client | Returns `Results.Problem(statusCode: 500)` |
| `CS-016` | Error | Relative file-write path that can depend on the IIS working directory | Guidance only because temporary, content-root, and application-data destinations are not interchangeable |
| `CS-017` | Warning | Mutable static collection state in a request-serving process | Guidance to use scoped, cache, or durable state |
| `CS-018` | Warning | Missing IIS in-process declaration or explicit `UseKestrel()` | Guidance only |
| `CS-019` | Error | Singleton dependency graph captures a scoped or transient service | Project-scan guidance with affected service types |
| `CS-020` | Error | Registered service or Minimal API handler requests an unregistered dependency | Project-scan guidance with the missing type |
| `CS-021` | Error | Circular constructor-injection dependency | Project-scan guidance with the detected cycle |

## Repair Guard and Rescan

Repair reads the source, creates a deterministic patch set, prioritizes a broad composed edit over nested overlaps, and applies edits from the end of the file. It then writes once, rescans, and restores the original bytes if new errors appear. When a `.csproj` is available, CSHARP-X-RAY also compares compiler error counts before and after the write and rolls back on regression.

Non-UTF-8 sources are not rewritten. Minimal API handlers and methods are promoted to `async` only when a proven repair inserted `await`. Authorization and file-destination decisions remain guidance because no general mechanical replacement is safe.

## Project Scan

The project scanner recursively reads `.cs`, `.csproj`, and `web.config`. It ignores generated and dependency directories including `bin`, `obj`, `.git`, `.vs`, `node_modules`, and `Migrations`.

Roslyn extracts generic, inferred, and extension-method DI registrations and compares them with constructors, primary constructors, and Minimal API handler parameters. Independent endpoint lambdas remain separate transaction and ownership scopes.

## VS Code Commands

- `CSHARP-X-RAY: Scan Active File`
- `CSHARP-X-RAY: Scan Project`
- `CSHARP-X-RAY: Apply Safe Repairs`
- `CSHARP-X-RAY: Copy AI Report`
- `CSHARP-X-RAY: Save AI Report`
- `CSHARP-X-RAY: Save SARIF Report`
- `CSHARP-X-RAY: Copy MCP Configuration`
- `CSHARP-X-RAY: Verify Git Change`

Save-time scanning is enabled by default. Quick Fix is shown only when the finding contains a deterministic source patch.

## CLI

From a built repository checkout or the packaged executable:

```powershell
csharp-xray scan .\src
csharp-xray scan .\src\OrderEndpoints.cs --json .\report.json --fail-on-error
csharp-xray repair .\src\OrderEndpoints.cs
csharp-xray scan-project .\src --json .\project-report.json --fail-on-error
csharp-xray verify-change . --base-ref origin/main --format sarif --json .\csharp-xray.sarif --fail-on-error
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
- `csx_verify_change`

Use **Copy MCP Configuration** to obtain a standalone-client configuration. MCP stdout contains JSON-RPC responses only.

The NuGet MCP tool is also discoverable from MCP Registry metadata:

```powershell
dnx CSharpXray.Roslyn@0.2.0 --yes mcp
```

## NuGet and CI

Use the analyzer in builds and IDEs with:

```powershell
dotnet add package CSharpXray.Analyzers --version 0.2.0
```

Use the CLI's SARIF output with GitHub Code Scanning:

```yaml
- run: csharp-xray verify-change . --base-ref origin/main --format sarif --json csharp-xray.sarif
- uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: csharp-xray.sarif
```

The Roslyn MCP server is published as `CSharpXray.Roslyn`, and the build analyzer is published as `CSharpXray.Analyzers`.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `csharpXray.autoScanOnSave` | `true` | Scan changed C# and project files |
| `csharpXray.maxBytes` | `4194304` | Reject a single source file larger than this limit |
| `csharpXray.maxFiles` | `1000` | Limit project discovery work |

## Safety and Limitations

- Scanning is local. The VSIX uses its bundled Roslyn bridge; the repair command starts `dotnet build --no-restore` only when it finds a `.csproj` to verify a proposed edit.
- Runtime configuration, provider translations, deployment permissions, and real concurrency behavior are not proven by static analysis.
- DI analysis uses Roslyn syntax and semantic information plus conservative fallback behavior. It does not replace runtime Microsoft.Extensions.DependencyInjection validation.
- The extension requires VS Code `^1.102.0` and is not enabled in untrusted workspaces.
- Static checks complement, but do not replace, compilation, tests, provider integration tests, security review, and production observation.

## Part of AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) installs the X-ray extensions together. Report bugs and request features in [GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues).

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
