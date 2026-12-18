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

## License

Apache-2.0
