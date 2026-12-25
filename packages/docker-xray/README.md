[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.docker-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.docker-xray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.docker-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.docker-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# DOCKER-X-RAY

DOCKER-X-RAY checks a Dockerfile before you run `docker build`. It reports the problems that otherwise appear minutes into a build, or weeks later when the same Dockerfile produces a different image:

- **Unpinned inputs**: base images without a tag or on `latest`, tags without a digest, and apt, apk, pip, and global npm installs without a version.
- **COPY/ADD sources the build context cannot provide**: missing paths, letter-case mismatches, paths that leave the context, and files removed by `.dockerignore`.
- **Broken multi-stage references**: misspelled, later, self-referencing, out-of-range, and duplicate stages in `FROM`, `COPY --from`, and `RUN --mount`.

It reads files only. It does not start Docker, contact a registry, or change your Dockerfile. Findings are available in VS Code Problems, through a CLI, and through a local MCP server for AI agents.

## Quick Start

1. Install it: `ext install ShunsukeF.docker-xray`.
2. Open a `Dockerfile`, `Dockerfile.*`, `*.Dockerfile`, or `Containerfile`.
3. Run **DOCKER-X-RAY: Scan Active Dockerfile** or **DOCKER-X-RAY: Scan Workspace**, then review **Problems**.

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.docker-xray)
- [Japanese README](README.ja.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

## Rules

| Rule | Severity | Detects |
| --- | --- | --- |
| `DOCKERX-000` | Error | No `FROM`, an instruction other than `ARG` before the first `FROM`, an unterminated heredoc, or `COPY`/`ADD` without a destination |
| `DOCKERX-PIN-001` | Warning | A base image or `COPY --from` image without a tag or on `latest` |
| `DOCKERX-PIN-002` | Info | An image pinned by tag but not by digest |
| `DOCKERX-PIN-003` | Info | A base image that depends on an `ARG` without a default |
| `DOCKERX-PIN-004` | Warning | `apt-get`/`apt install`, `apk add`, `pip install`, or `npm install -g` packages without a version |
| `DOCKERX-COPY-001` | Error | A `COPY`/`ADD` source that matches nothing in the build context, including letter-case mismatches |
| `DOCKERX-COPY-002` | Error | A source that points outside the build context |
| `DOCKERX-COPY-003` | Error | A source that exists but is excluded by `.dockerignore` or `<Dockerfile>.dockerignore` |
| `DOCKERX-STAGE-001` | Error / Warning | `COPY --from` or `RUN --mount=from=` that names a later stage, the current stage, an out-of-range index, or an unknown name that the builder would pull as an image |
| `DOCKERX-STAGE-002` | Error | `FROM` that uses a stage defined later |
| `DOCKERX-STAGE-003` | Error | A stage alias that is already in use |

Every finding carries the stage, source location, evidence, a remediation hint, and a review disposition. Put `# dockerx-ignore <RULE-ID>` on the comment line directly above an instruction to suppress a rule for that instruction.

## Build Context

The build context defaults to the directory that contains the Dockerfile. When the real build uses another context, such as `docker build -f docker/api.Dockerfile .`, pass that directory as `contextPath` (MCP) or `--context` (CLI). Otherwise COPY findings describe a build you do not run.

## What It Does Not Do

- No automatic repair. A correct digest, package version, or path cannot be derived from the Dockerfile alone, so DOCKER-X-RAY reports and stops.
- No Docker daemon operations, image vulnerability scanning, Compose files, or base-image selection.
- No evaluation of `ENV`/`ARG` values inside `COPY` sources, heredoc script bodies, `sh -c "..."` strings, `ONBUILD` triggers, or named build contexts passed with `--build-context`. Sources and references that contain `$` are skipped.
- A scan that reports nothing is not a guarantee that the build succeeds.

## VS Code

- `DOCKER-X-RAY: Scan Active Dockerfile`
- `DOCKER-X-RAY: Scan Workspace`
- `DOCKER-X-RAY: Copy AI Report`
- `DOCKER-X-RAY: Copy MCP Configuration`

| Setting | Default | Purpose |
| --- | --- | --- |
| `dockerXray.autoScanOnSave` | `true` | Scan a Dockerfile after save |
| `dockerXray.maxBytes` | `1048576` | Reject a Dockerfile larger than this limit |
| `dockerXray.maxFiles` | `50` | Limit a workspace scan to this many Dockerfiles |

Workspace scans skip `.git`, `node_modules`, `vendor`, `dist`, `build`, `out`, `target`, `bin`, `obj`, and virtual-environment directories.

## MCP

DOCKER-X-RAY registers a local stdio MCP server for compatible VS Code clients.

| Tool | Purpose |
| --- | --- |
| `dockerx_scan` | Scan one Dockerfile. Arguments: `filePath`, optional `contextPath`, `workspaceRoot`, `maxBytes` |
| `dockerx_scan_workspace` | Find and scan the Dockerfiles in a workspace |
| `dockerx_diff_scans` | Compare two saved reports as resolved, persisted, or regressed |
| `dockerx_explain_rule` | Return the rationale, remediation, and repair boundary of a rule |

The server only reads Dockerfiles, build contexts, and reports inside the open workspace folders. A request outside them fails with `DOCKERX_BOUNDARY`.

Agents should fix the Dockerfile from the evidence, take versions and digests from a registry or lock file instead of inventing them, then run `dockerx_scan` again and compare with `dockerx_diff_scans`.

## CLI

```text
docker-xray scan <Dockerfile|directory> [--context <dir>] [--workspace <root>] [--format json|sarif] [--json <report.json>] [--fail-on-error]
docker-xray diff <before.json> <after.json> [--fail-on-regressed]
docker-xray explain <rule-id>
```

## License

Apache-2.0
