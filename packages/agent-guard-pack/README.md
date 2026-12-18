# AGENT GUARD PACK

AGENT GUARD PACK installs four extensions that stop AI coding agents from repeating the same failure in VS Code.

| Extension | Role |
| :--- | :--- |
| THINK-X-RAY | Records edits, executions, hypotheses, and checkpoints. Detects A-B-A edit oscillation, the same failure three times in a row, scope drift, and blind edits. |
| ContextTrim | Compresses command output for the agent and locks execution after the same command fails three times with the same Git diff. |
| Shintoghi | Checks AI-written code for structural problems before it spreads. |
| Hyogi | Convenes a multi-model council with `convene_ai_council` to get independent opinions when the agent is stuck. |

## How the pieces connect

1. THINK-X-RAY or ContextTrim detects that the agent is repeating the same failure.
2. The finding (`THINK-002`) or the circuit breaker message tells the agent to stop retrying and, if Hyogi is available, to call `convene_ai_council`.
3. Hyogi returns independent opinions so the agent can choose a different approach.

The extensions do not depend on each other. Each one works alone, and the handoff is plain text in the finding or block message.

## Task scope

ContextTrim's `contexttrim_task` and THINK-X-RAY's `thinkx_anchor` both take a goal and allowed paths, but they work differently.

- `contexttrim_task` lives for the session. It adds the goal and acceptance criteria to tool results and warns immediately when an operation touches a path outside the allowed paths.
- `thinkx_anchor` is stored in `.xray/think-xray.sqlite`. It also takes a task kind and invariants, and uses the edit history to detect scope drift and premature structure afterwards.

When both are installed, give both the same goal and allowed paths at the start of a task.

## Instruction files

Hyogi's `hyogi.initRules` and ContextTrim's `inazumaPwsh.setupAgentInstructions` both write to `.github/copilot-instructions.md`. Each one adds or updates only its own marker-delimited block, so running both does not overwrite the other.

## License

Apache-2.0
