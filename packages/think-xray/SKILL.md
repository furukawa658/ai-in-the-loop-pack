---
name: think-xray
description: Use deterministic metacognitive guardrails during multi-step coding and debugging. Call thinkx_anchor before edits, thinkx_hypothesize before bug fixes, thinkx_scan on repeated friction, and thinkx_checkpoint before changing subtasks.
---

# THINK-X-RAY Metacognitive Workflow

## 1. Anchor Before Editing

Call `thinkx_anchor` before the first edit with a verifiable goal, task kind, minimal allowed paths, and invariants. Update the anchor when requirements legitimately expand the scope.

## 2. Hypothesize Before Fixing

After a failure, read the failing code and record a falsifiable statement, exact verification command, and distinct fallback plan with `thinkx_hypothesize`. Do not repeat the same conceptual fix after an unchanged failure signature.

## 3. Scan On Friction

Call `thinkx_scan` after two consecutive failed checks, on any THINK-X-RAY diagnostic, or after five or more file edits.

- `LOOPING`: stop editing the oscillating block, checkpoint, and change the hypothesis.
- `STUCK`: execute the registered fallback or inspect upstream inputs.
- `DRIFTING`: compare the change set with the anchor and remove scope drift before continuing.
- `HEALTHY`: continue with the current bounded path.

## 4. Checkpoint Before Context Switches

Call `thinkx_checkpoint` every six to eight edit steps and before changing subtasks. Record verified progress, rejected hypotheses, and remaining risks.

## Stop Conditions

Stop for human approval when the task would expand the anchored scope, change an invariant, delete or roll back user work, publish externally, or replace a rejected hypothesis without new evidence.
