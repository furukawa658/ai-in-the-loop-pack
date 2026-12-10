[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![DIAGRAM-X-RAY feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/diagram-xray/media/readme/diagram-xray-demo.gif)

DIAGRAM-X-RAY exposes silent Mermaid and SVG defects and links every Mermaid finding to the document block found by DOC-X-RAY.

# DIAGRAM-X-RAY

**For AI agents.**

An AI-agent MCP scanner and bounded repair engine for Mermaid and SVG syntax, identity, flow, text-boundary, and label-collision evidence.

A human installs and approves the extension in VS Code. VS Code only hosts the local MCP server; the AI agent is the primary operator and consumes the machine-readable report.

## Agent Quick Start

1. Install `ShunsukeF.diagram-xray` and approve its MCP server.
2. Let the active AI agent discover the contributed local stdio server.
3. Ask the agent to scan the target, follow the report's repair policy, rescan, and stop with evidence when approval or source regeneration is required.

Example:

> Generate or edit the target, run the matching DIAGRAM-X-RAY MCP scan, apply only deterministic allowed changes, rescan, compare the reports, and return unresolved or non-automatable findings as evidence.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source](https://github.com/furukawa658/ai-in-the-loop-pack)

## Why This Exists

The agent may apply only deterministic Mermaid label quoting and supported arrow or declaration normalization. Repeated IDs, ambiguous relationships, and SVG coordinate issues require human approval or source regeneration. A rescan determines resolved, persisted, or regressed state.

## Agent Capabilities

- Detect Mermaid labels requiring quotes, repeated node IDs, dense LR flows, fabricated arrows, legacy graph declarations, missing or empty declarations, duplicate edges, self-loops, empty decisions, and oversized labels.
- Detect SVG text outside the viewBox and overlapping estimated label bounds.
- Return a shared diagram target ID, content hash, source span, and surrounding heading for direct correlation with DOC-X-RAY findings.
- Classify findings as automatic, AI-review, or human-review decisions so the agent knows when to stop and ask.
- Repair only affected Mermaid labels and supported arrow or declaration normalization.
- Require source-side correction for ID references and SVG coordinates instead of inventing relationships or geometry.

## Agent Inputs and Outputs

- Input: Mermaid, Markdown, `.svg`.
- Tools: `diagramx_scan`, `diagramx_repair`, `diagramx_scan_workspace`, and `diagramx_diff_scans`.
- Output: structured findings with IDs, source locations, severity, evidence, repair eligibility, and stop conditions.
- Verification: save the before report, apply only the allowed action, rescan, and compare the reports.

## CLI Fallback

AI-operated automation can invoke the packaged CLI from a build or extension directory. Use the machine-readable JSON output as input to the same scan, correction, rescan, and diff loop.

```powershell
node dist/cli.cjs scan <target>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

CLI subcommands and repair inputs are extension-specific. The MCP tools listed above are the authoritative agent interface.

## Safety Boundary

- Scanning and static analysis stay local.
- Read-only scans do not mutate the source artifact.
- A repair-capable tool applies only its explicit deterministic policy.
- Unsupported, ambiguous, stale, out-of-range, or unverified changes stop the loop.
- Regeneration belongs to the source document or generator when structural intent cannot be inferred.

## License

Apache License 2.0.
