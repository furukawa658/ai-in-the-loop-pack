![typescript-xray feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/typescript-xray/media/typescript-xray.jpg)

# TYPESCRIPT-X-RAY

Project maps, impact analysis, and deterministic source guards for TypeScript, built for AI coding agents. It complements `tsc` and ESLint and does not repeat their diagnostics.

[日本語](README.ja.md)

Everything runs locally. Project code is parsed with the TypeScript compiler API and is never executed.

## Tools

| MCP tool | What it returns |
| --- | --- |
| `typescriptx_map` | Packages, framework hints, exports, imports, top-level symbols, and runtime import cycles |
| `typescriptx_impact` | References, callers, dependent files, related tests, and the line ranges an edit should stay within |
| `typescriptx_scan` | Findings plus the public API surface of each package |
| `typescriptx_heal` | Bounded repairs, verified by a rescan and rolled back on regression |
| `typescriptx_diff_scans` | Resolved, persisted, and regressed findings, and added, removed, or changed exports |

## Rules

| Code | Finding | Automatic repair |
| --- | --- | --- |
| TS-000 | Syntax error; the file is not analyzed further | No |
| TS-001 | Runtime circular import (type-only and dynamic imports are excluded) | Adds `import type` to a type-only edge when `verbatimModuleSyntax` is enabled |
| TS-002 | Relative import that crosses a package boundary | No |
| TS-003 | Package subpath that the target `exports` field does not expose | No |
| TS-101 | React effect adds a listener or interval and returns no cleanup | Adds the cleanup for `window`/`document` listeners with a stable handler and for `const` interval IDs |
| TS-102 | React state array, object, `Map`, or `Set` mutated in place | No |
| TS-201 | Angular component or directive with an endless stream or interval and no teardown | No |

## Commands

- TYPESCRIPT-X-RAY: Scan Workspace
- TYPESCRIPT-X-RAY: Show Project Map
- TYPESCRIPT-X-RAY: Show Symbol Impact
- TYPESCRIPT-X-RAY: Apply Safe Repairs (asks before writing)
- TYPESCRIPT-X-RAY: Copy Latest AI Report

## Limits and stop conditions

- Analyzes `.ts`, `.tsx`, `.mts`, and `.cts`. Declaration files, hidden directories, `node_modules`, and build output directories are skipped.
- Stops with an error above 4,000 files; point it at a narrower directory. Files over 2 MB are skipped and listed in `limitations`.
- Angular templates, string-based lookups, and runtime reflection are not analyzed.
- API drift compares declared annotations; inferred types are not expanded.
- A missing finding does not prove that the code is free of the defect.
- Repairs refuse a stale `expectedHash`, never touch files that are not valid UTF-8, and do not run your tests. Run `tsc` and your tests afterwards.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
