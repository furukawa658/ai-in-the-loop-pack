[![VS Marketplace](https://img.shields.io/visual-studio-marketplace/v/ShunsukeF.pipe-xray?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/ShunsukeF.pipe-xray)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# PIPE-X-RAY

VS Code利用者とCI保守担当者は、GitHub Actionsを実行する前に、危険な式、権限、依存関係、パス、cache、実行制御の不具合を検出する必要がある。

PIPE-X-RAYはローカル静的解析を行い、workflowを実行せず、安定したworkflow、job、step、dependency、SARIF、MCPの根拠を返す。

## クイックスタート

1. インストールする: `ext install ShunsukeF.pipe-xray`。
2. VS CodeでGitHub Actionsの`.yml`または`.yaml`を開く。
3. **PIPE-X-RAY: Scan Active Workflow** を実行し、**問題**を確認する。Quick Fixを選択した後は再スキャンする。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

![PIPE-X-RAYのProblemsとworkflow graph](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/pipe-xray/media/pipe-xray-overview.png)

## 検出対象

- `run`へ直接展開した信頼できないevent式（`PIPEX-SEC-001`）。
- `pull_request_target`での信頼できないPR head checkout（`PIPEX-SEC-002`）。
- `secrets: inherit`の過剰継承（`PIPEX-SEC-003`）とsecretの直接展開（`PIPEX-SEC-005`）。
- 外部起動可能workflowでのself-hosted runner（`PIPEX-SEC-004`）。
- 非推奨runner imageと古い公式Action major（`PIPEX-OPS-001`）。
- 不正な`needs`、DAG cycle、SHA未固定Action、`write-all`、local path欠落、cache key、timeout欠落。

## VS Code

- active workflowまたはworkspace全体をscanする。
- YAMLの正確な行・列をProblemsへ表示する。
- timeout欠落、`write-all`、非推奨runnerへ明示選択のQuick Fixを適用する。
- job依存関係graphを表示する。
- 制約、位置、evidence、CWE、修復方針を含むAI reportをcopyする。
- VS CodeやClaude Desktopなどで使えるMCP設定をcopyする。

コマンドは次のとおりである。

- `PIPE-X-RAY: Scan Active Workflow`
- `PIPE-X-RAY: Scan Workspace`
- `PIPE-X-RAY: Show Workflow Graph`
- `PIPE-X-RAY: Copy AI Report`
- `PIPE-X-RAY: Save AI Report`
- `PIPE-X-RAY: Copy MCP Configuration`

直後のstepにある規則を抑制する場合は次のcommentを使う。

```yaml
# pipexray-ignore: PIPEX-SEC-001
- run: echo "${{ github.event.issue.title }}"
```

projectごとのrule有効化とseverityは`.pipexray.yml`で設定する。

```yaml
rules:
  PIPEX-SEC-001:
    severity: error
  PIPEX-SEC-004: false
```

## CLI

```powershell
node dist/cli.cjs scan .\.github\workflows\ci.yml --workspace .
node dist/cli.cjs scan .\.github\workflows\ci.yml --workspace . --format sarif --json report.sarif
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

MCP toolは次のとおりである。

- `pipex_scan`、`pipex_scan_workspace`: networkを使わずworkflowをscanする。
- `pipex_diff_scans`: 保存済みreportを比較する。
- `pipex_explain_rule`: ruleの危険性、attack path、CWE、最小修正を返す。
- `pipex_trace_dependency`: 指定jobの上流・下流だけを返す。

## 安全性

local static analysisだけを実行する。workflow実行、GitHub Actionsへの通信、secret解決、provider移行は行わない。scan中にYAMLを変更しない。Quick Fixも利用者が明示的に選んだときだけYAMLを変更する。YAML不正やsize上限超過はsourceを変更せず拒否する。

## Source

[ai-in-the-loop-pack](https://github.com/furukawa658/ai-in-the-loop-pack)

## License

Apache License 2.0。
