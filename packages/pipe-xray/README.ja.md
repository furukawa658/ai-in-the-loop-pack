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
- 同系workflow間の設定差（timeout、Actionのref、`with`入力、shell、strategyのflag）を、多数派または指定fileを基準に一覧化する。
- 許可したsettingKeyだけを基準値へそろえ、対象全体を再scanし、回帰があれば自動で元へ戻す。

## workflow間の設定差の修正

1. `pipex_compare_workflows`は、差があるsettingKey、基準値、各差分の修正可否を返す。対象は`pattern`（例: `publish-*.yml`）または`files`で選ぶ。基準値は、同じjobまたはstepを持つworkflowの過半数が共有する値とする。`baselinePath`を指定した場合は、そのworkflowの値を基準にする。
2. `pipex_fix_drift`に`settings`を渡すと、fileを書き換えずに計画と`planId`を返す。`apply: true`と`expectedPlanId`を付けて再度呼ぶと、その計画だけを適用する。
3. 修正は単一のscalar値だけをその場で置換または追加する。comment、他の値のquote、`${{ }}`式のbyteは変わらない。適用後は対象の全workflowを再scanし、新しいfindingが1件でも出れば全fileを元へ戻す。
4. 返された`snapshotId`を`pipex_restore_drift_fix`へ渡すと、後からでも元のbyteへ戻せる。snapshotはworkspaceの`.xray/pipe-xray/snapshots/`に保存する。

変更しない値: `runs-on`、`permissions`、名前にtoken・secret・pass・credential・key・auth・certを含む`with`入力（reportでは値を伏せる）、`${{ }}`を含む値、scalar以外または複数行の値、表記を保てない数値。YAML aliasを使うfileは編集しない。これらは`blockedBy`付きで報告し、人間が判断する。UTF-8でないworkflowを含む対象は拒否する。`baselinePath`を指定した場合は、基準fileにあるjobとstepだけを比較する。

## エージェントの入力と出力

- 入力: GitHub Actions `.yml`, `.yaml`。
- tool: `pipex_scan`, `pipex_scan_workspace`, `pipex_diff_scans`, `pipex_explain_rule`, `pipex_trace_dependency`, `pipex_compare_workflows`, `pipex_fix_drift`, `pipex_restore_drift_fix`。
- 出力: ID、元資料位置、重大度、evidence、修正可否、停止条件を含む構造化finding。
- 検証: 修正前reportを保存し、許可された操作だけを実行し、再scanしてreportを比較する。

## CLI代替

AIが動かす自動処理では、build済みまたは拡張機能内のCLIも利用できる。machine-readable JSONを、scan、修正、再scan、diffの同じloopへ渡す。

```powershell
node dist/cli.cjs scan <target>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
node dist/cli.cjs drift --pattern "publish-*.yml" --fail-on-drift
node dist/cli.cjs fix-drift --pattern "publish-*.yml" --setting <settingKey> [--apply --plan-id <planId>]
node dist/cli.cjs restore-drift <snapshotId>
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
