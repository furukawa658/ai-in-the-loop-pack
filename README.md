[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# AI-IN-THE-LOOP Complete X-RAY Pack

**For AI agents that generate, edit, and verify code and non-code artifacts in VS Code with the complete X-RAY portfolio.**

AI-IN-THE-LOOP PACK is an MCP tool suite for AI agents. It converts generated presentations, spreadsheets, documents, PDFs, diagrams, MDX, Playwright tests, OpenAPI contracts, TypeScript Zod schemas, Java, C#, Blazor, Rust, Python source, Windows/browser UI state, and GitHub Actions workflows into deterministic, machine-readable evidence. ChaosForge then generates reproducible local HTTP, stream, state, protocol, and resource failures so the agent can expose missing resilience and verify a repair under the same request sequence.

A human installs the extension pack and approves its use. After that, the AI agent is the primary operator.

## Agent Quick Start

1. Install and approve `ShunsukeF.ai-in-the-loop-pack` in VS Code.
2. Let the agent discover the local stdio MCP servers contributed by the twenty-one bundled extensions.
3. Ask the agent to scan the target, consume the structured report, apply only an allowed correction, and rescan until the stop condition is met.

Example:

> Generate the requested artifact, scan it with the matching X-ray tool, fix only findings supported by the report, rescan, and report any unresolved item that requires source regeneration or human approval.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

AGENT GUARD PACK has been retired. Structural guarding, ContextTrim, and Hyogi are available through the existing [`ShunsukeF.shintoghi`](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.shintoghi) extension.

## X-RAY Purpose Packs

Choose an installation unit by repeated workflow, then install individual language extensions only when that toolchain is present:

| Workflow | Install |
| --- | --- |
| Office artifacts | [X-RAY Office Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-office-pack) |
| Documentation and diagrams | [X-RAY Docs Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-docs-pack) |
| .NET and Blazor | [X-RAY .NET Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-dotnet-pack) |
| Web and API testing | [X-RAY Web and API Testing Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-web-api-pack) |
| CI and resilience | [X-RAY CI and Resilience Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-ci-resilience-pack) |
| Every X-RAY family | [AI-IN-THE-LOOP Complete X-RAY Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) |

Java-X-RAY, Python-X-RAY, and Rust-X-RAY stay available as standalone language extensions. DOCKER-X-RAY is a standalone extension for Dockerfile preflight checks.

## Agent Loop

```text
generate or edit
  -> X-ray scan
  -> machine-readable findings
  -> bounded correction or source regeneration
  -> rescan
  -> diff
  -> rollback, stop, or converge
```

Each report exposes stable IDs, locations, severity, rule-specific evidence, and structured remediation inputs. Tools classify changes as resolved, persisted, or regressed. Destructive or ambiguous corrections are not inferred; the agent stops and reports the evidence when a repair policy requires source regeneration or explicit approval.

## Included MCP Tools

| Product | AI-agent input | Primary MCP tools |
| --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | `.pptx` | `slidex_scan`, `slidex_scan_workspace`, `slidex_apply_patch`, `slidex_heal`, `slidex_diff_scans`, `slidex_rollback` |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | `.xlsx`, `.csv` | `sheetx_scan`, `sheetx_scan_workspace`, `sheetx_diff_scans` |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `.docx`, Markdown | `docx_scan`, `docx_scan_workspace`, `docx_read_slice`, `docx_handoff`, `docx_diff_scans` |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | GitHub Actions YAML | `pipex_scan`, `pipex_scan_workspace`, `pipex_diff_scans`, `pipex_explain_rule`, `pipex_trace_dependency` |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | `.pdf` | `pdfx_scan`, `pdfx_repair`, `pdfx_scan_workspace`, `pdfx_diff_scans` |
| [OCR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray) | Screenshots, clipboard images, and scanned PDFs | `ocrx_read`, `ocrx_scan`, `ocrx_heal`, `ocrx_glossary` |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | Mermaid, draw.io, SVG, Markdown | `diagramx_compose`, `diagramx_scan`, `diagramx_repair`, `diagramx_scan_workspace`, `diagramx_diff_scans` |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | `.mdx` | `mdxx_scan`, `mdxx_repair`, `mdxx_scan_workspace`, `mdxx_diff_scans` |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | Playwright `*.spec.*`, `*.test.*` | `pwx_scan`, `pwx_repair`, `pwx_scan_workspace`, `pwx_diff_scans` |
| [JAVA-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | `.java` | `javax_scan`, `javax_repair`, `javax_scan_workspace`, `javax_diff_scans`, `javax_explain_rule` |
| [CSHARP-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | `.cs`, `.csproj`, `web.config` | `csx_scan`, `csx_repair`, `csx_scan_project`, `csx_inspect_structure`, `csx_diff_scans` |
| [BLAZOR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | `.razor`, `.razor.cs`, `.razor.css`, `Program.cs` | `blazorx_scan`, `blazorx_heal`, `blazorx_map`, `blazorx_impact`, `blazorx_scaffold` |
| [RUST-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray) | `.rs`, `Cargo.toml` | `rust_scan`, `rust_heal` |
| [PYTHON-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray) | `.py` | `pythonx_map`, `pythonx_impact`, `pythonx_scaffold`, `pythonx_scan`, `pythonx_heal` |
| [TYPESCRIPT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | `.ts`, `.tsx`, `.mts`, `.cts` | `typescriptx_map`, `typescriptx_impact`, `typescriptx_scan`, `typescriptx_heal`, `typescriptx_diff_scans` |
| [DOCKER-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.docker-xray) | `Dockerfile`, `Containerfile` | `dockerx_scan`, `dockerx_scan_workspace`, `dockerx_diff_scans`, `dockerx_explain_rule` |
| [OPENAPI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | OpenAPI 3.1 YAML / JSON | `openapi_scan`, `openapi_heal`, `openapi_scan_project`, `openapi_check_drift`, `openapi_probe`, `openapi_slice` |
| [UI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | Windows UI Automation and CDP browser UI | `ui_scan`, `ui_act` |
| [A11Y-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | HTML and local browser pages | `a11yx_scan`, `a11yx_probe`, `a11yx_repair`, `a11yx_diff_scans` |
| [ZOD-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | TypeScript Zod schemas | `zod_scan`, `zod_heal`, `zod_preview`, `zod_fuzz`, `zod_compile_llm_schema`, `zod_slice` |
| [MOCK-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | OpenAPI, Zod, C# DTO schemas and `*.fixtures.json` | `generate_edge_fixtures`, `audit_test_data`, `heal_test_fixtures`, `start_edge_mock_server`, `stop_edge_mock_server` |
| [ChaosForge](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | Local HTTP(S), mock routes, timing, streams, protocol, auth, state, and resource boundaries | `start_chaos_proxy`, `set_chaos_rule`, `get_chaos_events`, `stop_chaos_proxy` |

## What The Agent Receives

- Stable artifact, block, shape, cell, page, node, job, and finding identities where the format exposes them.
- Cross-tool Mermaid correlation from DOC-X-RAY to DIAGRAM-X-RAY through shared target ID, content hash, source span, and heading context.
- Source locations and numeric or structural evidence, not screenshots alone.
- Rule IDs, severity, review disposition, repair eligibility, and bounded patch inputs.
- Before-and-after report comparison for resolved, persisted, and regressed findings.
- Explicit limitations that distinguish agent repair from source regeneration or human review.

## Safety Model

Scans run locally. Read-only tools do not modify source artifacts. Repair tools accept only explicit allowlisted operations and reject stale reports, unsupported targets, and out-of-range mutations. Where rollback exists, the previous bytes can be restored after a failed or regressed verification.

## Repository

```text
packages/
  xray-core/       # shared report, diff, CLI, and MCP contracts
  slidex-ray/      # PPTX scanning and bounded repair
  sheet-xray/      # XLSX and CSV diagnostics
  doc-xray/        # DOCX and Markdown diagnostics
  pipe-xray/       # GitHub Actions analysis
  pdf-xray/        # PDF diagnostics and bounded repair
  ocr-xray/        # Windows OCR for images and scanned PDFs
  diagram-xray/    # deterministic Mermaid/draw.io compose, scan, and bounded repair
  mdx-xray/        # MDX diagnostics and bounded repair
  playwright-xray/ # Playwright test diagnostics and bounded repair
  java-xray/       # Java 17/21 and Spring Boot/JPA diagnostics
  csharp-xray/     # C#, ASP.NET Core, EF Core, and IIS diagnostics
  blazor-xray/     # Blazor scan, topology, impact, repair, and scaffold
  rust-xray/       # Rust AST diagnostics and guarded repairs
  python-xray/     # Python project context, impact, scan, and guarded repair
  typescript-xray/ # TypeScript project map, impact, scan, and guarded repair
  docker-xray/     # Dockerfile pinning, build-context, and stage-reference preflight (standalone)
  openapi-xray/    # OpenAPI 3.1, contract drift, and bounded repair
  zod-xray/        # TypeScript Zod diagnostics and deterministic schema tools
  ui-xray/         # Windows UIA and browser CDP scan/action/diff
  a11y-xray/       # HTML and browser accessibility scan/repair/diff
  mock-xray/       # deterministic fixtures and test-data chaos
  chaos-forge/     # deterministic HTTP/TCP/state fault injection
  contract-impact/ # OpenAPI change tracing through Zod, TypeScript, forms, and A11Y (not published)
  extension-pack/  # Marketplace bundle for all twenty-one extensions
```

## Development

```powershell
npm install
npm run check
npm test
```

## License

Apache License 2.0.
