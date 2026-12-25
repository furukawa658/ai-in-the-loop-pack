[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-ci-resilience-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-ci-resilience-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-ci-resilience-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-ci-resilience-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

![xray-ci-resilience-pack feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/xray-ci-resilience-pack/media/xray-ci-resilience-pack.jpg)

# X-RAY CI and Resilience Pack

**For AI agents that inspect CI workflows and verify failure handling with deterministic local test data and faults.**

Install PIPE-X-RAY, MOCK-X-RAY, and ChaosForge with one Marketplace entry. The agent can inspect GitHub Actions dependencies, generate or audit boundary fixtures, and reproduce controlled local HTTP, stream, protocol, state, and resource failures.

## Quick Start

1. Install `ShunsukeF.xray-ci-resilience-pack` in VS Code and approve its MCP servers.
2. Open a workflow or define the local API boundary to test.
3. Ask the agent to scan dependencies, create edge fixtures, inject one deterministic fault, and rerun the focused verification.

```text
Scan this GitHub Actions workflow, trace the affected jobs,
create boundary fixtures, inject a deterministic timeout, and report recovery evidence.
```

## Included Extensions

| Extension | Input | AI-agent role |
| --- | --- | --- |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | GitHub Actions YAML | Workflow scan, explanation, diff, and dependency trace |
| [MOCK-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | Schemas and fixtures | Edge data, bias audit, healing, and local mock server |
| [ChaosForge](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | Local HTTP(S), stream, state, protocol, and resource boundaries | Reproducible fault injection and event trace |

Choose the [AI-IN-THE-LOOP Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) when the same agent also validates Office files, documentation, web contracts, and language-specific source.

- [Japanese README](README.ja.md)
- [Source and issues](https://github.com/furukawa658/ai-in-the-loop-pack)

Apache License 2.0.

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-ci-resilience-pack&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
