---
name: diagram-compose-loop
description: Generate and verify Mermaid or draw.io diagrams with DIAGRAM-X-RAY. Use when an AI agent must create, edit, or inspect an architecture, workflow, state, or relationship diagram from source code or specifications. Do not use for image-only analysis, arbitrary freehand graphics, or rendering engines unrelated to DIAGRAM-X-RAY.
---

# Deterministic Diagram Compose Loop

Use DIAGRAM-X-RAY as the diagram authority. Do not hand-write raw Mermaid layout ordering or draw.io `mxGraphModel` coordinates when a logical graph can express the intended source.

## Mandatory Workflow

1. Extract logical topology.
   - Identify each node with a stable `id`, concise `label`, semantic `role`, optional `groupId`, and `emphasis`.
   - Identify each edge with `from`, `to`, optional short `label`, and semantic `kind`.
   - Group related nodes only when the source supports the boundary. Add an explicit integer `tier` when the group represents an ordered layer.
   - Reject guessed IDs, relationships, or meaning. Keep unknown details as an open finding.

2. Validate the graph before composition.
   - Node and group IDs must be unique and contain only letters, numbers, underscores, or hyphens.
   - Every edge endpoint must exist.
   - Do not submit duplicate `from`/`to` edges.
   - Keep labels concise enough to be read without horizontal scrolling.

3. Compose deterministically.
   - Call `diagramx_compose` with `format: "mermaid"` for Markdown or `.mmd` sources.
   - Call `diagramx_compose` with `format: "drawio"` for `.drawio` or `.dio` sources.
   - Use `intent` only when the source establishes `architecture`, `workflow`, or `state`.
   - Preserve the returned artifact, metrics, advisories, and self-scan result together.

4. Respect cognitive-load gates.
   - If `status` is `split_required`, do not write the empty artifact.
   - Follow `suggestedSplitGroups` and produce one overview plus bounded detail diagrams.
   - Treat `COMPOSE-HUB-OVERLOAD` as evidence that the source should introduce an abstraction or split the diagram.

5. Close the scan and repair loop.
   - Write the compiled artifact to the target file.
   - Call `diagramx_scan` on the written file.
   - Apply only findings whose review disposition is `automatic` through `diagramx_repair`.
   - Rescan the repaired file. Stop if automatic repair fails to converge or if serialization cannot be re-parsed.
   - When before and after reports exist, call `diagramx_diff_scans` and confirm there are no regressed findings.

6. Stop at the source boundary.
   - `AI-review`: return the evidence and regenerate from the logical source; do not invent a relationship or reroute intent.
   - `human-review`: stop and ask for approval when identity, endpoint meaning, or source structure is ambiguous.
   - Plain SVG coordinate or visual-intent findings are not automatically converted into draw.io geometry.

## Semantic Mapping

- `actor`: user, client, trigger, or external principal.
- `process`: service, component, function, worker, or module.
- `decision`: conditional branch, routing gate, or policy decision.
- `datastore`: database, queue, cache, or object storage.
- `external`: third-party API or SaaS system.
- `note`: static state or explanatory annotation.

- `sync`: direct request or primary step transition.
- `async`: event, message, webhook, or pub/sub flow.
- `data`: persistence or read/write operation.
- `fallback`: retry, error, rollback, or reverse-flow path.

## Compose Input Example

```json
{
  "format": "drawio",
  "intent": "architecture",
  "groups": [
    { "id": "backend", "label": "Backend", "tier": 1 },
    { "id": "data", "label": "Data", "tier": 2 }
  ],
  "nodes": [
    { "id": "client", "label": "Client", "role": "actor" },
    { "id": "api", "label": "API gateway", "role": "process", "groupId": "backend", "emphasis": "primary" },
    { "id": "database", "label": "Database", "role": "datastore", "groupId": "data" }
  ],
  "edges": [
    { "from": "client", "to": "api", "label": "HTTPS", "kind": "sync" },
    { "from": "api", "to": "database", "label": "Read", "kind": "data" },
    { "from": "api", "to": "client", "label": "Error", "kind": "fallback" }
  ]
}
```

## Completion

The loop is complete only when:

- the artifact is produced by `diagramx_compose` or the task is explicitly blocked by `split_required`;
- `diagramx_scan` has run on the written artifact;
- automatic findings are zero or repair convergence failed safely without writing;
- any AI-review or human-review finding is reported with evidence and a clear next owner;
- the final response states the format, target file, scan outcome, and remaining review boundary.
