# Changelog

## 0.1.1

- Restrict automatic async repairs to real calls in the nearest async function.
- Preserve BOM, shebang, comments, module docstrings, and `__future__` import placement.
- Reject syntax-regressing repairs before writing and use unsaved editor text for Quick Fix positions.
- Add `ELECTRON_RUN_AS_NODE` to copied MCP configuration and remove a duplicate command declaration.

## 0.1.0

- Add compact project mapping, symbol impact analysis, and preview-only Python scaffolding for AI agents.
- Add deterministic `PY-001` through `PY-008` scans with bounded repair inputs.
- Add guarded multi-round healing, snapshot rollback, and idempotent CLI and MCP behavior.
- Add VS Code Problems diagnostics, safe Quick Fix actions, save-time scanning, Copilot Chat tools, and automatic stdio MCP registration.
- Add English and Japanese Marketplace documentation and the PYTHON-X-RAY icon.
