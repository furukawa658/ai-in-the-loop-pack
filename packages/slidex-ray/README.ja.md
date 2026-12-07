[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# SLIDEX-RAY

**AIエージェント向け。**

AIエージェントがPowerPoint `.pptx` のgeometry、group child、text fittingを検査し、対象を限定して修正するMCP engineである。

人間が行うのはVS Codeへの拡張インストールと利用承認である。VS Codeはlocal MCP serverを登録するhostにすぎず、主な操作者はmachine-readable reportを消費するAIエージェントである。

## エージェント向けクイックスタート

1. `ShunsukeF.slidex-ray`をインストールし、MCP server利用を承認する。
2. AIエージェントへ登録済みlocal stdio MCP serverを検出させる。
3. エージェントに対象のscan、reportに従った限定修正、再scanを実行させ、人間承認または元source再生成が必要ならevidence付きで停止させる。

指示例:

> 対象を生成または編集した後、対応するSLIDEX-RAY MCP scanを実行する。確定的に許可された変更だけを適用し、再scanしてreportを比較する。未解消または自動化できない指摘はevidenceとして返す。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## AI向けである理由

AIエージェントはslide、shape、group、座標、text metric、anomalyのevidenceを受け取る。修正はallowlist内のgeometry・typography operationだけで行い、再scanする。古いhash、nested group、範囲外結果、rollback不能な回帰では停止する。

## AIエージェント向け機能

- slide表示順と非表示slideを判定し、shape、group、正規化座標、text metricのevidenceを返す。
- 推定文字overflow、shape overlap、safe margin違反、group直下child overflowを検出する。
- move_shape、resize_shape、move_group_child、resize_group_child、set_text_autofit、shrink_font_sizeだけを許可する。
- group直下childでslide座標系とgroup local座標系を扱う。
- hash・範囲を検証し、再scan、解消・残存・回帰のdiff、snapshot rollbackを行う。

## エージェントの入力と出力

- 入力: `.pptx`。
- tool: `slidex_scan`, `slidex_scan_workspace`, `slidex_diff_scans`, `slidex_apply_patch`, `slidex_heal`, and `slidex_rollback`。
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
