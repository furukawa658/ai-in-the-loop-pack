# SLIDEX-RAY

[Japanese version](README.ja.md)

SLIDEX-RAY scans PowerPoint `.pptx` internals and returns layout findings as structured JSON, VS Code Problems, CLI output, and MCP results.

Version 0.2 adds a bounded repair path for non-group shape position and size. Every patch validates the original file hash, persists a snapshot, applies only the targeted OpenXML geometry, rescans the PPTX, computes a diff, and rolls back on a new error or verification failure.

## Capabilities

- Resolve the actual PowerPoint presentation display order.
- Extract shape, text, and group IDs with normalized coordinates.
- Detect estimated text overflow, shape overlap, safe-margin violations, and group-child overflow.
- Report hidden slides separately.
- Preview and apply one safe-margin correction from VS Code.
- Apply validated `move_shape` and `resize_shape` patch sets through CLI and MCP.
- Restore the exact source snapshot through explicit rollback.
- Compare scans as resolved, persisted, or regressed findings.

## Safety Boundary

SLIDEX-RAY v0.2 can change only a targeted non-group shape's `x`, `y`, `width`, or `height`.

It does not edit text, fonts, colors, rotation, z-order, groups, slides, charts, media, animations, SmartArt, OLE, or slide masters. Stale hashes, unsupported targets, malformed arguments, group targets, and out-of-bounds results are rejected without changing the source file.

## VS Code Commands

- `SLIDEX-RAY: Scan Active PPTX`
- `SLIDEX-RAY: Scan Workspace`
- `SLIDEX-RAY: Preview Safe-Margin Patch`
- `SLIDEX-RAY: Copy AI Report`
- `SLIDEX-RAY: Save AI Report`

`slidexRay.autoScanOnSave` updates Problems when a saved PPTX changes. A safe-margin Quick Fix always shows a patch preview and requires explicit confirmation.

## MCP Tools

- `slidex_scan`
- `slidex_scan_workspace`
- `slidex_diff_scans`
- `slidex_apply_patch`
- `slidex_rollback`
- `slidex_heal`

`slidex_heal` is limited to one patch attempt in v0.2.

## CLI

```powershell
node dist/cli.cjs scan .\deck.pptx
node dist/cli.cjs scan .\deck.pptx --json .\reports\scan.json
node dist/cli.cjs diff .\reports\before.json .\reports\after.json
node dist/cli.cjs apply-patch .\reports\scan.json .\patch-set.json
node dist/cli.cjs rollback .\apply-result.json
node dist/cli.cjs heal .\reports\scan.json .\patch-set.json --max-attempts 1
```

## Privacy

- No network requests.
- No PPTX upload.
- No telemetry.
- Local OpenXML ZIP/XML processing only.
- Repair snapshots remain in the local `.slidex` directory unless an explicit snapshot path is supplied.

## Limitations

Text overflow uses a fast estimate without font rendering and is labeled `ESTIMATED`. SLIDEX-RAY does not claim pixel-perfect PowerPoint rendering parity. Unsupported PPTX structures remain read-only.

## Source

https://github.com/furukawa658/ai-in-the-loop-pack

## License

Apache License 2.0.
