[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# SHEET-X-RAY

**AIエージェント向け。**

AIエージェントへ`.xlsx`・`.csv`の数式、参照、結合範囲、表示状態、文字見切れの確定的evidenceを返すMCP scannerである。

人間が行うのはVS Codeへの拡張インストールと利用承認である。VS Codeはlocal MCP serverを登録するhostにすぎず、主な操作者はmachine-readable reportを消費するAIエージェントである。

## エージェント向けクイックスタート

1. `ShunsukeF.sheet-xray`をインストールし、MCP server利用を承認する。
2. AIエージェントへ登録済みlocal stdio MCP serverを検出させる。
3. エージェントに対象のscan、reportに従った限定修正、再scanを実行させ、人間承認または元source再生成が必要ならevidence付きで停止させる。

指示例:

> 対象を生成または編集した後、対応するSHEET-X-RAY MCP scanを実行する。確定的に許可された変更だけを適用し、再scanしてreportを比較する。未解消または自動化できない指摘はevidenceとして返す。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## AI向けである理由

AIエージェントはworkbook、sheet、cell、formula、reference、anomaly IDを受け取る。数式再計算やworkbook変更は行わない。保存したreportを比較し、解消・残存・回帰を分類する。静的な表示推定をExcelとの画素一致として扱わない。

## AIエージェント向け機能

- formula error token、存在しないsheet reference、静的に検出できるcircular referenceを検出する。
- 結合範囲内のdata衝突と、列metadataから推定した文字見切れを検出する。
- 非表示worksheetの指定読取とCSV delimiter上書きを扱う。
- 1fileまたはworkspaceをscanし、元表計算を変更せず保存済みJSON reportを比較する。

## エージェントの入力と出力

- 入力: `.xlsx`, `.csv`。
- tool: `sheetx_scan`, `sheetx_scan_workspace`, and `sheetx_diff_scans`。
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
