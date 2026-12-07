[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# PIPE-X-RAY

**AIエージェント向け。**

AIエージェントへGitHub Actions workflowのsecurity、依存関係、権限、path、cache、実行制御、job影響を返すMCP static analyzerである。

人間が行うのはVS Codeへの拡張インストールと利用承認である。VS Codeはlocal MCP serverを登録するhostにすぎず、主な操作者はmachine-readable reportを消費するAIエージェントである。

## エージェント向けクイックスタート

1. `ShunsukeF.pipe-xray`をインストールし、MCP server利用を承認する。
2. AIエージェントへ登録済みlocal stdio MCP serverを検出させる。
3. エージェントに対象のscan、reportに従った限定修正、再scanを実行させ、人間承認または元source再生成が必要ならevidence付きで停止させる。

指示例:

> 対象を生成または編集した後、対応するPIPE-X-RAY MCP scanを実行する。確定的に許可された変更だけを適用し、再scanしてreportを比較する。未解消または自動化できない指摘はevidenceとして返す。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## AI向けである理由

AIエージェントは正確なYAML位置、rule ID、利用可能なCWE・attack path、dependency trace、SARIF互換data、最小修正evidenceを受け取る。scan時にworkflow実行、GitHub Actions通信、secret解決は行わない。

## AIエージェント向け機能

- script injection、pull_request_target checkout、secrets継承・展開、self-hosted公開、旧runtime、SHA未固定Actionを検出する。
- needs、DAG cycle、write-all権限、local path、cache key、timeout欠落を検査する。
- 正確なYAML位置、SARIF互換output、rule説明、CWE・attack path、dependency traceを返す。
- workflow実行、network access、secret解決、YAML変更なしでscan・diffする。

## エージェントの入力と出力

- 入力: GitHub Actions `.yml`, `.yaml`。
- tool: `pipex_scan`, `pipex_scan_workspace`, `pipex_diff_scans`, `pipex_explain_rule`, and `pipex_trace_dependency`。
- 出力: ID、元資料位置、重大度、evidence、修正可否、停止条件を含む構造化finding。
- 検証: 修正前reportを保存し、許可された操作だけを実行し、再scanしてreportを比較する。

## CLI代替

AIが動かす自動処理では、build済みまたは拡張機能内のCLIも利用できる。machine-readable JSONを、scan、修正、再scan、diffの同じloopへ渡す。

```powershell
node dist/cli.cjs scan <target>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

subcommandとrepair入力は拡張ごとに異なる。MCP toolをAIエージェントの正規interfaceとする。

## 安全境界

- scanとstatic analysisはlocalで実行する。
- read-only scanは元成果物を変更しない。
- repair対応toolは明示した確定的方針だけを適用する。
- 未対応、曖昧、古いreport、範囲外、未検証の変更では停止する。
- 構造意図を推測できない場合は、元documentまたはgeneratorで再生成する。

## ライセンス

Apache License 2.0。
