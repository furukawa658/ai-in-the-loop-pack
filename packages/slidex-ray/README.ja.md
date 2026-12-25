[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# SLIDEX-RAY

**AIエージェントと、PowerPoint生成結果を確認する人向け。**

AIが生成したPowerPointのレイアウト、タイポグラフィ、ブランド規約、納品前不備をローカルで検査し、安全な修正だけを検証・ロールバック付きで適用する。VS Codeのリンター、MCPサーバー、CLIの3つの経路で利用できる。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)
- [Issue](https://github.com/furukawa658/ai-in-the-loop-pack/issues)

## 30秒で試す

1. 拡張機能をインストールする。

   ```text
   ext install ShunsukeF.slidex-ray
   ```

2. VS Codeのエクスプローラーで `.pptx` を右クリックし、**SLIDEX-RAY: Scan Deck (Problems Panel)** を選ぶ。結果は標準の**問題**ビューへ表示される。
3. エージェントの修復ループを使う場合は、ローカルMCPサーバーを承認し、次の指示をAIチャットへ貼り付ける。

   ```text
   deck.pptx を SLIDEX-RAY でスキャンしてください。フォント、余白、レイアウトの
   確定的で安全な修正だけを適用し、再スキャンしてレポートを比較してください。
   残った文字のはみ出しや自動修復できない指摘は、根拠付きで返してください。
   ```

MCP接続時に修復手順が渡されるため、エージェントは次のループを実行する。

```text
slidex_scan -> slidex_get_shapes -> slidex_plan_patch -> slidex_apply_patch -> verification（回帰時は自動rollback）
```

## エージェントとレビュワーに選ばれる理由

- **既定で省トークン。** scanはshape treeではなく件数と短いfindingだけを返す。3 slideのテストdeckで76.8%小さく、deckが大きいほど差が広がる。compact JSON、重大度順、`maxAnomalies`上限と省略件数を備える。
- **reportを貼り戻さない。** scan結果は`reportPath`へ保存され、後続toolはそのpathを受け取る。大きなJSONがcontext windowを往復しない。
- **必要な所だけ掘り下げる。** `slidex_get_shapes`は1 slide分を短縮textで返す。`detail=anomalies`でevidence、`detail=full`で全量を取得する。
- **修正loopを自走できる。** `slidex_plan_patch`がsafe-margin移動とブランドフォント置換を起案し、`slidex_apply_patch`はinline `patches`も受け付ける。適用ごとに圧縮済みverification、diff、rollback用`applyResultPath`を返す。
- **ブランド規約を共有できる。** `slidex.config.json`でフォント、色、最小文字サイズ、禁止文字列、非表示slide方針をproject単位で固定する。
- **文章修正を数値で導ける。** CJK加重の`textBudget`、未完了marker検知、`textHash`により、AIエージェントが意味を保って短縮し、styleを維持したまま`replace_text`を適用できる。
- **使い方を内蔵。** 接続時にserverが確定的patchとagent rewriteの2 laneを区別する手順を送る。

```text
slidex_scan -> slidex_get_shapes -> slidex_plan_patch -> slidex_apply_patch -> verification（回帰時は自動rollback）
```

## AI向けである理由

AIエージェントはslide、shape、group、座標、text metric、anomalyのevidenceを受け取る。修正はallowlist内のgeometry・typography operationだけで行い、再scanする。古いhash、nested group、範囲外結果、rollback不能な回帰では停止する。

## AIエージェント向け機能

- slide表示順と非表示slideを判定し、shape、group、正規化座標、text metricのevidenceを返す。
- 推定文字overflow、shape overlap、safe margin違反、group直下child overflowを検出する。
- move_shape、resize_shape、move_group_child、resize_group_child、set_text_autofit、shrink_font_sizeだけを許可する。
- group直下childでslide座標系とgroup local座標系を扱う。
- hash・範囲を検証し、再scan、解消・残存・回帰のdiff、snapshot rollbackを行う。

## ブランド規約と2 lane修正

`slidex.config.json`をdeckのdirectoryまたは親directoryへ置くと自動検出する。明示する場合はCLIの`--config`またはMCPの`configPath`を使う。scan結果へ`configPath`と`configHash`を記録し、設定またはprofileが異なるreport同士のdiffを拒否する。

```powershell
node dist/cli.cjs init --preset jp-biz
node dist/cli.cjs init --from .\approved-master.pptx
```

VS Codeでは「SLIDEX-RAY: Initialize Brand Config (slidex.config.json)」から同じ設定を生成できる。

`init --from`はdeckを書き換えず、themeまたはslide masterが定義し、slideの内容と食い違わない値だけを設定へ書く。全候補の理由、slide番号、図形IDは`slidex.config.evidence.json`へ保存する。`needs-review`の候補は人が確認してから追記する。画像はページ余白の判定だけに使う。

lane Aはgeometryやブランドfontなどの確定的patchである。lane Bは意味判断を含む文章修正で、`SLD-TXT-001`の`textBudget`または`SLD-DLV-004`を確認し、`slidex_get_shapes`の`textHash`を使って`expectedTextHash`付き`replace_text`を適用する。group内shape、stale hash、ambiguityがある場合は停止する。

## エージェントの入力と出力

- 入力: `.pptx`。
- tool: `slidex_scan`, `slidex_scan_workspace`, `slidex_get_shapes`, `slidex_diff_scans`, `slidex_plan_patch`, `slidex_apply_patch`, `slidex_heal`, `slidex_rollback`。
- 出力: ID、元資料位置、重大度、evidence、修正可否、停止条件を含む構造化finding。
- 検証: 修正前reportを保存し、許可された操作だけを実行し、再scanしてreportを比較する。

## VS Codeの問題パネル

エクスプローラーで `.pptx` を右クリックし、**SLIDEX-RAY: Scan Deck (Problems Panel)** を実行する。各指摘はルールIDと重大度を標準の問題ビューへ表示する。修復できる指摘は、問題ビューのQuick Fixまたは「SLIDEX-RAY: Compare Finding Repair (Before / After)」で修正前後を比較できる。修復は`.slidex/preview/`のコピーへ適用し、元のPPTXは書き換えない。対象領域の図はPPTXの構造から描いた模式図で、PowerPointの描画ではない。保存時の自動scanが不要なら `slidexRay.autoScanOnSave` を無効にする。

## CLIとGitHub Actions

自動処理では、パッケージ済みCLIのJSON reportを利用する。

```powershell
node dist/cli.cjs init --preset jp-biz
node dist/cli.cjs scan <target.pptx> --profile presentation --config slidex.config.json --json slidex-report.json --fail-on-error
node dist/cli.cjs visual <slide-1.png> <slide-2.png> --json visual-report.json
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

[`templates/github-actions/slidex-ray.yml`](templates/github-actions/slidex-ray.yml)を、`.pptx`を管理するリポジトリへコピーする。Pull Requestで変更されたdeckをscanし、`slidex.config.json`の変更時は全deckを再scanする。短い結果表をGitHub Job Summaryへ出力し、errorが残る場合またはdeckをscanできない場合はcheckを失敗させる。詳細reportはworkflow artifactへ保存する。

MCP toolはAIエージェントの正規interfaceとする。visual scanはPowerPointの描画を行わないため、承認済みのローカル手順で出力したPNGを渡す。

## 安全境界

- scanとstatic analysisはlocalで実行する。
- read-only scanは元成果物を変更しない。
- repair対応toolは明示した確定的方針だけを適用する。
- 未対応、曖昧、古いreport、範囲外、未検証の変更では停止する。
- 構造意図を推測できない場合は、元documentまたはgeneratorで再生成する。

## ライセンス

Apache License 2.0。
