[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

![JAVA-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/java-xray/media/readme/java-xray-demo.gif)

JAVA-X-RAY checks generated Java and Spring Boot code with deterministic, JDK-free rules.

# JAVA-X-RAY

For VS Code users and AI agents that generate or modify Java 17/21 and Spring Boot 3/JPA code, JAVA-X-RAY reports silent defects that can compile successfully and still fail under production traffic, concurrency, persistence, or architecture review.

It scans Java source locally without starting a JDK, Maven, or Gradle build. Findings are available through VS Code Problems, CLI, and MCP, with bounded source repairs for a small set of unambiguous patterns.

## Quick Start

1. Install it: `ext install ShunsukeF.java-xray`.
2. Open a `.java` file or Java workspace in VS Code.
3. Run **JAVA-X-RAY: Scan Active Java File** or **JAVA-X-RAY: Scan Workspace**, then review **Problems**.
4. Use **JAVA-X-RAY: Apply Bounded Repairs** only for findings whose automatic edit is listed below, then rescan.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

## Rules

| Rule | Severity | Detects | Automatic repair |
| --- | --- | --- | --- |
| `JAVA-000` | Error / Warning | A file cannot be parsed, or a directory scan is truncated by the file/depth limit | No mutation; truncated directory repair is refused |
| `JAVA-001` | Error | `AutoCloseable` allocations outside try-with-resources and unbounded `Files.lines`, `walk`, `list`, or `find` streams | Agent or human source edit |
| `JAVA-002` | Error / Warning | Empty catches, direct `printStackTrace`, and wrapped exceptions that lose the original cause | Add the missing caught exception as the cause argument |
| `JAVA-003` | Error / Warning | Non-public or final `@Transactional` methods, self-invocation, and repository calls in loops | Structured remediation only |
| `JAVA-004` | Error | Mutable Spring singleton fields and retained `SimpleDateFormat` | Structured remediation only |
| `JAVA-005` | Warning | `Optional<T>` fields or parameters and unguarded `.get()` calls | Replace known `Optional` variables' `.get()` with `.orElseThrow()` |
| `JAVA-006` | Error | Concatenated SQL/JPQL and exposed Lombok entity `toString()` fields | Add `@ToString.Exclude` and the missing Lombok import |
| `JAVA-007` | Error / Warning | Controller-to-Repository shortcuts, reverse layer dependencies, direct entity API exposure, and cyclic packages | Structured remediation only |

The scanner validates syntax through `java-parser` and uses source offsets and class, field, method, annotation, import, and package structure to produce deterministic rule findings. It does not replace Java compilation, IDE type resolution, framework runtime behavior, or security review.

## VS Code

The extension contributes:

- `JAVA-X-RAY: Scan Active Java File`
- `JAVA-X-RAY: Scan Workspace`
- `JAVA-X-RAY: Apply Bounded Repairs`
- `JAVA-X-RAY: Copy MCP Configuration`

Workspace scans recursively inspect `.java` files and exclude `.git`, `.gradle`, `node_modules`, `target`, `build`, `dist`, `out`, and `bin` directories. Saving a Java file triggers a scan by default. Repair commands rescan after applying edits and roll back if a new finding is introduced. A directory repair is refused when the scan reached a configured file or traversal limit.

| Setting | Default | Purpose |
| --- | --- | --- |
| `javaXray.autoScanOnSave` | `true` | Scan a changed Java file after save |
| `javaXray.maxBytes` | `2097152` | Reject an individual Java file larger than this limit |
| `javaXray.maxFiles` | `200` | Limit a directory scan to this many Java files |

## MCP

JAVA-X-RAY registers a local stdio MCP server for compatible VS Code clients. It exposes:

- `javax_scan`
- `javax_repair`
- `javax_scan_workspace`
- `javax_diff_scans`
- `javax_explain_rule`

A scan returns stable rule IDs, severity, source location, evidence, and remediation guidance. Agents should apply only the requested bounded edit, run `javax_scan` again, and use `javax_diff_scans` when before and after reports are available.

## CLI

From a built repository checkout:

```powershell
node dist/cli.cjs scan .\src\main\java
node dist/cli.cjs scan .\Service.java --json .\report.json --fail-on-error
node dist/cli.cjs repair .\AccountEntity.java
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

## Safety and limitations

- Scanning, repair, and reporting operate on local source files; the extension does not execute Java applications.
- The scanner is deterministic, but symbol resolution is not a compiler-grade type analysis.
- Automatic repair is limited to missing exception causes, known `Optional.get()` calls, and Lombok `@ToString.Exclude` additions.
- Resource lifetime, transaction boundaries, package cycles, dynamic SQL, DTO design, and dependency inversion still require agent or human review.
- A project that relies on dynamic imports or framework-generated types can require project-specific interpretation of cross-file findings.

## Part of AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) installs JAVA-X-RAY with deterministic checks for generated documents, Office files, PDFs, diagrams, MDX, and CI workflows.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
