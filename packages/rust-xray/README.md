[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.rust-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![rust-xray feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/rust-xray/media/rust-xray.jpg)

# RUST-X-RAY

**For AI agents that generate or edit Rust source.**

RUST-X-RAY scans Rust with a native `syn`-based AST engine and returns compact, deterministic `RUST-001` through `RUST-016` findings. The agent can stop on unsupported cases, apply only guarded `TextEdit` repairs, and rescan before accepting the result. It complements Clippy rather than replacing it: use Clippy for compiler-integrated lint breadth and RUST-X-RAY for deterministic agent-facing reports and bounded repairs.

A human installs and approves the extension. The AI agent is the primary operator through `#rust_scan` and `#rust_heal`, the stdio MCP server, or the bundled CLI.

## Agent Quick Start

1. Install `ShunsukeF.rust-xray` in VS Code on Windows x64, Linux x64/arm64, or macOS arm64/x64 and approve its MCP server.
2. Ask the agent to run `#rust_scan` on a Rust file or workspace.
3. Apply `#rust_heal` only to the reported guarded repairs, then rescan the target.

```text
Scan ./src with #rust_scan. Apply only the fixes exposed by the report, then rescan and report unresolved RUST-* findings.
```

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray)
- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

## Before and After

Before: the agent parses long compiler or Clippy output and may repeat unsafe shortcuts such as `.unwrap()`, redundant clones, blocking I/O in async code, or unguarded FFI panic paths.

After: RUST-X-RAY returns rule IDs, source locations, remediation hints, and bounded patch inputs. A repair command changes only diagnostics that include an eligible patch, then returns a new scan for comparison.

## Included Checks

| Range | Primary coverage |
| --- | --- |
| `RUST-001` to `RUST-004` | production unwraps, placeholders, dropped results, direct indexing |
| `RUST-005` to `RUST-008` | clone and allocation escapes, owned read-only parameters, `Arc<Mutex<T>>` usage |
| `RUST-009` to `RUST-012` | blocking I/O and sleep, sync mutex guards across await, discarded futures |
| `RUST-013` to `RUST-015` | unsupported unsafe blocks, FFI panic paths, hardcoded secrets |
| `RUST-016` | lint suppression without a `reason` |

`#[cfg(test)]` code, test functions, and `tests/` directories are excluded from production-only rules. Individual lines can use `// rust-xray:ignore RUST-001` or a comma-separated rule list.

## Repair Boundary

- Repair edits are applied from higher to lower byte offsets after overlap and UTF-8 boundary checks.
- A `.unwrap()` repair is proposed only when the enclosing Rust function returns `Result` and the receiver is likely result-bearing.
- Tokio rewrites are proposed only when `tokio` is present in `Cargo.toml`.
- `rustXray.addMissingDeps` is disabled by default. When explicitly enabled, a heal can add only the `fs` and `time` features needed by the selected findings.
- `unsafe`, FFI panic, index, ownership-signature, and placeholder findings are reported without an automatic edit.

## CLI

```powershell
rust-xray scan ./src --fail-on-error
rust-xray heal ./src --rules RUST-001,RUST-009
rust-xray scan ./src --add-missing-deps
```

The VS Code extension also contributes Problems diagnostics, Quick Fix actions, MCP tools, and AI-agent tools. Repairs update `Cargo.toml` only when the corresponding setting or argument is explicitly enabled.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `rustXray.autoScanOnSave` | `true` | Scan a saved Rust file |
| `rustXray.addMissingDeps` | `false` | Allow guarded Tokio dependency edits during repair |
| `rustXray.binaryPath` | `""` | Use a custom native scanner binary |

## Requirements and Limitations

- Version 0.2.0 uses OS-specific VSIX packages for Windows x64, Linux x64 (musl), Linux arm64 (musl), macOS arm64, and macOS x64. Marketplace selects the package for the current VS Code target.
- The scanner uses `syn` syntax, so syntactically invalid Rust cannot produce a report until parsing succeeds.
- Repair eligibility is intentionally narrower than the number of detected rules. A finding without `suggestedPatches` requires source regeneration or human review.
- Rust source is processed locally by the bundled executable. The extension does not contain a network client or telemetry code path.

## License

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
