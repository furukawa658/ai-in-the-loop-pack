[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.python-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.python-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

![python-xray feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/python-xray/media/python-xray.jpg)

# PYTHON-X-RAY

**For AI agents that generate, edit, and verify Python source in VS Code.**

PYTHON-X-RAY gives an AI agent compact Python project context, caller and test impact, deterministic `PY-001` through `PY-008` findings, and guarded multi-round repairs. It focuses on silent exception swallowing, import-cycle escapes, type-verification bypasses, mutable defaults, missing I/O boundaries, blocking async code, ORM/resource lifecycle problems, and files that have grown beyond a focused agent editing context.

A human installs the extension and approves its MCP server. The AI agent is the primary operator through Copilot Chat tools, stdio MCP, or the bundled CLI.

## Agent Quick Start

1. Install `ShunsukeF.python-xray` with `ext install ShunsukeF.python-xray`, or install [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack).
2. Call `pythonx_map` before reading several Python files.
3. Call `pythonx_impact` before changing an existing function or class.
4. Preview `pythonx_scaffold` before creating a project-conforming module.
5. Run `pythonx_heal`, then `pythonx_scan`, before accepting an agent-generated change.

```text
Call pythonx_map on this workspace. Use pythonx_impact for the target symbol, then apply the requested change, run pythonx_heal, and report any PY-* blocker that requires source regeneration or review.
```

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

## Before And After

Before: an agent reads many Python files, changes a symbol without its callers and tests, then hides a failing edge case with `except: pass`, `# type: ignore`, a function-scoped import, or an incomplete replacement.

After: `pythonx_map` returns the smallest structural view, `pythonx_impact` returns callers and pytest targets, `pythonx_scan` returns source locations and rule evidence, and `pythonx_heal` applies only bounded repairs that include a verified patch. Unsupported findings remain explicit blockers.

## Agent Tools

| Tool | Phase | Agent input | Agent result |
| --- | --- | --- | --- |
| `pythonx_map` | Before reading | Workspace or package path | Public signatures, framework hints, God files, and circular imports in compact text |
| `pythonx_impact` | Before editing | Symbol, optional file, depth | Definitions, transitive callers, and matching pytest files |
| `pythonx_scaffold` | During creation | Kind and name | Preview-only code aligned to detected async and framework conventions |
| `pythonx_scan` | After editing | Python file or workspace | Deterministic X-RAY `ScanResult` for `PY-001` through `PY-008` |
| `pythonx_heal` | After scanning | Python file or workspace | Guarded rounds, before/after scans, rollback state, and remaining blockers |

The stdio MCP server and Copilot Chat tools expose the same five capabilities. Scan results include stable rule IDs, source positions, evidence, review disposition, and bounded `TextEdit` inputs when a repair is eligible.

## Rule Catalog

| Rule | Detects | Automatic repair |
| --- | --- | --- |
| `PY-001` | Silent exception swallowing, `NotImplementedError`, and TODO/FIXME left in completion paths | No; agent or human must implement the behavior |
| `PY-002` | Function-scoped imports that can hide cycle workarounds | No; report the import and module graph |
| `PY-003` | `# type: ignore`, unconstrained `Any`, and forced casts | No; restore the underlying contract |
| `PY-004` | Mutable defaults and Pydantic v1-style patterns | No unsafe value conversion in the initial release |
| `PY-005` | Missing explicit text encoding and HTTP timeout policy | Bounded UTF-8 edit where the call is unambiguous; timeout policy requires review |
| `PY-006` | Blocking sleep, synchronous HTTP, or synchronous file I/O in async code | Chained `time.sleep` to `await asyncio.sleep` and missing import repair; requests/file I/O require review |
| `PY-007` | Session lifecycle boundaries and potential ORM lazy-load access in loops | Diagnostic only |
| `PY-008` | Files over 400 lines and functions or methods over 50 lines | Warning only |

Ignore a specific finding with a line comment such as `# python-xray:ignore PY-005`. An ignore comment changes only reporting for that line; it does not authorize a repair.

## Self-Healing Boundary

Each heal round takes an in-memory snapshot, applies non-overlapping patches in reverse source-offset order, rescans, and compares error signatures. A new non-repairable error or an error-count increase triggers snapshot restoration. Safe chained diagnostics, such as a missing `asyncio` import after rewriting a blocking sleep, are allowed into the next round.

The current implementation deliberately does not rewrite `items=[]` to `items=None` without proving and updating every body use. It also does not invent a fixed HTTP timeout value. These findings remain review items because an unconditional edit can change behavior.

## VS Code

The extension contributes Problems diagnostics, save-time scans, safe Quick Fix actions, report copying, MCP auto-registration, and these commands:

- `PYTHON-X-RAY: Scan Active File`
- `PYTHON-X-RAY: Scan Workspace`
- `PYTHON-X-RAY: Apply Safe Repairs to Active File`
- `PYTHON-X-RAY: Apply Safe Repairs to Workspace`
- `PYTHON-X-RAY: Copy AI Report`
- `PYTHON-X-RAY: Copy MCP Configuration`

## CLI

```powershell
python-xray map .
python-xray impact parse_order
python-xray scaffold model OrderInvoice
python-xray scan . --fail-on-error
python-xray heal . --max-rounds 3 --report .\python-xray-report.md
```

Use `scaffold --write` only for an explicitly approved file-creation step. The default is preview-only.

## Requirements And Limitations

- VS Code `1.102.0` or later.
- Scanning and bundling use JavaScript and the Lezer Python grammar; a Python interpreter, Ruff, or Mypy is not required for the implemented scanner.
- The project map resolves common static imports and symbol calls. Dynamic dispatch, runtime-generated symbols, and unknown import aliases are not guaranteed to be complete.
- Python-X-RAY complements parser, compiler, type-checker, pytest, framework, and security validation. It does not replace them.
- The extension is a workspace extension and does not enable file mutation in untrusted workspaces.
- Source files are processed locally by the bundled extension. This release includes no telemetry or network-client path.

## Part Of AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) installs Python-X-RAY with related tools for generated code, tests, APIs, Office files, PDFs, diagrams, documents, and CI workflows.

## License

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
