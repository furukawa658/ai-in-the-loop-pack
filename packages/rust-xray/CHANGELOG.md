# Changelog

## 0.2.0

- Publish target-specific VSIX packages for Windows x64, Linux x64/arm64, and macOS arm64/x64.
- Add RUST-016 for `#[allow(...)]` attributes without a recorded reason.

## 0.1.1

- Prevent nested synchronous functions and closures from inheriting an outer async repair context.
- Run the native Rust crate tests and `cargo check` healed fixtures in the package validation path.
- Add the required VS Code environment variables to copied MCP configuration.

## 0.1.0 - 2026-12-07

- Added the `syn`-based Rust scanner with `RUST-001` through `RUST-015` diagnostics.
- Added guarded CLI, MCP, Problems-panel, Quick Fix, and Language Model Tool repair flows.
- Added deterministic Tokio dependency gating, English and Japanese Marketplace README files, and the supplied extension icon.
