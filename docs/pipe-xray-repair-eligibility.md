# PIPE-X-RAY Repair Eligibility

## 1. Decision

Decision: defer PIPE-X-RAY v0.2 repair implementation.

The read-only scanner provides stable workflow, job, and step identities plus deterministic dependency and safety findings. The repository does not yet have a YAML mutation adapter, expression-aware preservation tests, exact rollback fixtures, or a policy for policy-sensitive fields.

No CI configuration repair issue is approved by this review.

## 2. Evidence Available

- Stable job IDs and step IDs are normalized from GitHub Actions YAML.
- Needs dependencies are converted into a graph and checked for missing jobs and cycles.
- Unpinned third-party actions, overbroad permissions, broken local paths, cache-key gaps, and missing timeouts are reported.
- Scan fixtures prove source YAML hashes remain unchanged.
- CLI and MCP results are equivalent and the scan path performs no network access or workflow execution.
- Matrix, environment, outputs, job identity, and step identity are retained as structured evidence.

## 3. Missing Eligibility Gates

The following evidence is required before any PIPE-X-RAY repair can be approved:

- A YAML edit adapter that preserves comments, anchors, quoting, scalar style, key order, and unrelated blocks where source formatting is an explicit contract.
- Stable source ranges or AST paths for each allowlisted property.
- Exact snapshot and rollback tests that restore byte-for-byte YAML.
- Expression evaluation boundaries for `${{ ... }}`, contexts, matrices, reusable workflows, and generated permissions.
- Protection against changing a syntactically valid workflow into a semantically different deployment path.
- Rescan and diff proof that no dependency, secret, environment, output, trigger, or permission regression is introduced.
- A policy for repository-local action and reusable workflow existence checks across worktrees.

## 4. Candidate v0.2 Scope

If the missing gates are completed, the only candidates for a future v0.2 investigation are:

- Add an explicit `timeout-minutes` value to a job only when repository policy supplies the approved value.
- Normalize an omitted job permission from an approved policy template when no expression or reusable workflow complicates inheritance.

These candidates are not approved for implementation. A future issue must prove exact targeting, reviewable YAML diffs, and rollback before exposing CLI, MCP, or VS Code controls.

## 5. Human Confirmation Boundary

The following operations remain human-confirmed:

- Secrets and credential references.
- Deployment environments and protection-rule assumptions.
- Branch, tag, pull-request, and release trigger policy.
- Job permissions, token scope, OIDC subjects, and write permissions.
- Reusable workflow inputs and cross-repository action references.
- Action version or commit updates.
- Deployment targets, infrastructure, external service, and production behavior changes.

## 6. Reconsideration Gate

Reconsider PIPE-X-RAY repair only when all of these facts are documented:

1. The target property has a stable AST path and a deterministic expected value.
2. The YAML patch preserves unrelated workflow semantics and source evidence.
3. Invalid and stale patches preserve the original hash.
4. Regression rollback restores exact bytes and passes rescan/hash checks.
5. The operation uses the shared patch lifecycle and stops at human review for policy-sensitive fields.
6. Local static validation passes without executing workflows or contacting external CI systems.
