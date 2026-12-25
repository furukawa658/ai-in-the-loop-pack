# DOCKER-X-RAY Scope and Repair Boundary

Investigation result for issue #247. It fixes the target instructions, the MVP, and the repair boundary of DOCKER-X-RAY 0.1.0.

## 1. Decision

- Ship a read-only Dockerfile scanner as `packages/docker-xray` (`ShunsukeF.docker-xray`) with CLI, MCP, and VS Code Problems.
- The MVP covers three failure classes: unpinned inputs, COPY/ADD source mismatches, and stage reference mismatches.
- No automatic repair is approved. Every rule is report-only.

## 2. Target Instructions

| Instruction | Used for | Evaluated |
| --- | --- | --- |
| `FROM` | Stage table, base image pinning, stage order | Image, `AS` alias, global `ARG` substitution including `${VAR:-default}` and `${VAR:+value}` |
| `ARG` before the first `FROM` | Resolving the image in `FROM` | Defaults only. Values passed with `--build-arg` are unknown |
| `COPY`, `ADD` | Build-context sources, `--from` stage or image | Shell and exec form, wildcards per path segment, `.dockerignore` |
| `RUN` | Package pinning, `--mount=...,from=` | apt-get/apt, apk, pip, and global npm installs on the instruction line |
| Parser directives | `# escape=` | Line continuation character |
| Heredocs | `RUN`, `COPY`, `ADD` | Body is skipped so that it is never read as instructions |

Other instructions are parsed for position and stage membership only.

## 3. Rules in the MVP

| Class | Rules | Reason for inclusion |
| --- | --- | --- |
| Structure | `DOCKERX-000` | Later rules need a valid stage table |
| Pinning | `DOCKERX-PIN-001` to `DOCKERX-PIN-004` | Reproducibility is lost without any build error |
| COPY reference | `DOCKERX-COPY-001` to `DOCKERX-COPY-003` | The build fails late, after earlier layers have run |
| Stage reference | `DOCKERX-STAGE-001` to `DOCKERX-STAGE-003` | A misspelled stage is silently pulled as an image |

Design choices that follow from how builders behave:

- Sources are matched against directory listings, not `stat`, so a letter-case mismatch is reported on Windows and macOS hosts as it would fail on a Linux builder.
- `.dockerignore` uses last-match-wins. `<Dockerfile>.dockerignore` takes precedence over the context `.dockerignore`. A source excluded by a rule is not reported when a later `!` exception can re-include its children.
- An unknown `--from` name without `/`, `:`, `.`, or `@` is a warning, because the builder treats it as an image name. A later, self, or out-of-range reference is an error.
- `FROM name AS name` is valid and treated as an image, not as a self reference.

## 4. Out of Scope

Fixed by the issue: Docker daemon operations, image vulnerability scanning, Compose operations, and automatic base-image selection.

Deferred from the MVP because they need evaluation the scanner does not have:

- `ENV`/`ARG` substitution inside `COPY`/`ADD` sources and `--from` values. Operands containing `$` are skipped.
- Named build contexts (`--build-context`) and remote contexts.
- Heredoc script bodies and commands inside `sh -c "..."`.
- `ONBUILD` triggers and base-image `ONBUILD` effects.
- Package managers other than apt, apk, pip, and global npm.
- Windows container paths that use backslashes.

## 5. Repair Boundary

| Finding | Why no automatic edit |
| --- | --- |
| Image tag or digest | The correct value exists only in a registry. The scanner has no network access, and an invented digest breaks the build |
| Package version | The correct version depends on the distribution release and repository state |
| COPY source | Whether to fix the path, create the file, change the context, or edit `.dockerignore` is a project decision |
| Stage reference | The nearest alias is offered as `evidence.suggestion`, but a similar name may be a real external image |
| Structure | Reordering instructions changes build semantics |

Consequences:

- `dockerx_explain_rule` returns `repair: "Report only..."` for every rule.
- Findings carry `review.disposition`: `ai_review` when an agent can edit after confirming evidence, `human_review` when the value is decided where the build is invoked.
- The scanner opens Dockerfiles, ignore files, and reports read-only and lists build-context directories. Tests assert that the Dockerfile hash is unchanged after a scan.

## 6. Safety Boundary

- No child process, network client, or hard-coded URL in runtime source. `test/hardening.mjs` enforces this.
- The MCP server receives the open workspace folders in `DOCKERX_WORKSPACE_ROOTS`. The Dockerfile, build context, workspace root, and report paths are resolved through symlinks and must stay inside them. A `workspaceRoot` argument can narrow the roots but not widen them. Violations fail with `DOCKERX_BOUNDARY`.
- Limits: 1 MiB per Dockerfile, 50 Dockerfiles per workspace scan (maximum 200), directory depth 12, 16 MiB per report.

## 7. Reconsideration Gate for Repair

Reconsider a repair tool only when all of these hold:

1. The replacement value comes from a source inside the workspace, such as a lock file or a policy file, not from inference.
2. The edit targets one token with a stable source range, and unrelated bytes are preserved.
3. A stale report or changed file hash rejects the edit.
4. Rescan and diff prove that no finding regressed, and rollback restores the exact bytes.
