[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# SHEET-X-RAY

**AIによるExcel生成と既存ブック解析向け。**

AIエージェント向けに、`.xlsx`・`.csv`の確定的な品質検査、トークン消費を抑えた構造マップ、明示指定した場合だけ動くレイアウト修復を提供するMCP toolである。

人間が行うのはVS Codeへの拡張インストールと利用承認である。VS Codeはlocal MCP serverを登録するhostにすぎず、主な操作者はmachine-readable reportを消費するAIエージェントである。

## エージェント向けクイックスタート

1. `ShunsukeF.sheet-xray`をインストールし、MCP server利用を承認する。
2. AIエージェントへ登録済みlocal stdio MCP serverを検出させる。
3. 大規模な既存ブックはcellを読む前に`sheetx_map`で構造を確認する。値・数式の変更前は、変更するcell・範囲・列を`sheetx_impact`へ渡し、影響先と印刷範囲を確認する。
4. 生成・編集後は`sheetx_scan`を実行し、`sheetx_plan`で候補を確認する。`sheetx_patch`はpreviewを確認してから別ファイルへ明示適用する。
5. 出力ファイルを再scanし、reportを比較して回帰がないことを確認する。

指示例:

> workbookの構造を先にmapし、対象を生成・編集したらscanする。patchはpreviewを確認し、明示した出力先だけへ適用する。その後に再scanしてreport差分が悪化していないことを確認する。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## AI向けである理由

AIエージェントはworkbook、sheet、cell、formula、reference、anomaly IDを受け取る。数式再計算やworkbook変更は行わない。保存したreportを比較し、解消・残存・回帰を分類する。静的な表示推定をExcelとの画素一致として扱わない。

## AIエージェント向け機能

- formula error、存在しないsheet reference、circular reference、結合範囲内のdata衝突、文字見切れを検出する。
- Excelが保存するshared formulaを展開し、scan、trace、formula patternを正しく判定する。
- 引用符のない日本語sheet名を解決し、正常な参照を循環や欠落として誤検出しない。
- UTF-8、UTF-16、Shift_JISのCSVを読み、日本語の見出しを保持する。
- 文字見切れの判定で、折り返し、縮小表示、結合範囲、非表示列、隣接cellへの表示を考慮する。
- 文字見切れfindingにAIが直接使える`recommendedColumnWidth`を出力する。
- 文字列として保存された数値と、同一列の支配的formula patternを崩す隣接hardcodeを検出する。
- 既存workbookを、範囲、見出し、R1C1式pattern、結合範囲、名前付き範囲、非表示sheet依存、macro、external linkのevidenceへ圧縮する。
- 対象cellから参照元、影響先、名前付き範囲、sheet間依存、循環、未解決参照を上限付きでtraceする。
- cell・範囲・列を変更する前に、影響を受ける下流のformulaと印刷範囲を返す。`SUM(B:B)`のような列全体参照も追跡する。
- 変更値がそのまま入るcellと、Excelでの再計算が必要なcellを分けて返す。volatile関数と、静的には判定できない`INDIRECT`・`OFFSET`も区別する。
- cell間・sheet間のformula参照を、安定したcell IDをnode IDとするMermaid図で返す。
- 数値文字列とformula pattern崩れについて、理由・risk・再検証条件を含むread-only修復候補を返す。
- 列幅、印刷時の横1page fit、先頭行固定を別ファイルへ確定的に適用する。
- 1fileまたはworkspaceをscanし、元表計算を変更せず保存済みJSON reportを比較する。
- 重大度の高いfindingを48KB以内で返し、全findingをlocal JSON reportへ保存する。

## エージェントの入力と出力

- 入力: `.xlsx`, `.csv`。
- tool: `sheetx_scan`, `sheetx_scan_workspace`, `sheetx_map`, `sheetx_trace`, `sheetx_impact`, `sheetx_plan`, `sheetx_patch`, `sheetx_diff_scans`.
- scan出力: ID、元資料位置、重大度、構造化evidence、修復hintを含む優先順のfinding。`reportPath`のJSONには全findingを保存し、全cellは含めない。
- map出力: 全cellを展開しない、tokenを抑えた構造summary。
- trace出力: 参照元・影響先のnode、formula edge、循環、未解決参照を上限付きで返す。`includeDiagram`でMermaid図を追加する。
- impact出力: 安定IDを持つ下流のformula cell、理由付きの`calculation.withoutCalculation`と`calculation.requiresExcelRecalculation`の範囲、影響を受ける印刷範囲、Mermaid図を返す。formulaは評価しないため、再計算が必要なcellの保存済みの値は古い。
- plan出力: read-only修復候補を返す。cell値・formulaは変更しない。
- patch出力: previewまたは適用結果、target hash、output hash、変更一覧。
- 検証: 修正前reportを保存し、許可された操作だけを実行し、再scanしてreportを比較する。

## CLI代替

AIが動かす自動処理では、build済みまたは拡張機能内のCLIも利用できる。machine-readable JSONを、scan、修正、再scan、diffの同じloopへ渡す。

```powershell
node dist/cli.cjs map <target>
node dist/cli.cjs trace <target> <sheet> <address> --direction both --include-hidden
node dist/cli.cjs impact <target> <sheet> <cell|range|column> --include-hidden
node dist/cli.cjs scan <target>
node dist/cli.cjs plan <target> --include-hidden
node dist/cli.cjs patch <target> --auto-fit-columns --fit-page-width --freeze-header
node dist/cli.cjs patch <target> --auto-fit-columns --apply --output <patched.xlsx>
node dist/cli.cjs diff <before.json> <after.json> --fail-on-regressed
```

subcommandとrepair入力は拡張ごとに異なる。MCP toolをAIエージェントの正規interfaceとする。

## 安全境界

- map、scan、patchはlocalで完結し、外部serviceを呼ばない。
- `sheetx_patch`は`apply`と出力先を明示しない限りpreviewだけを返す。
- traceは探索方向、深さ、node数を制限する。除外された非表示sheetとexternal workbookは追跡せず、未解決参照として返す。
- `sheetx_impact`はread-onlyで、再計算を行わない。外部data接続、macro実行、Excel互換のformula評価は対象外である。追跡していない範囲は結果の`limits`に示す。
- `sheetx_plan`はread-onlyである。修復候補を返すが、cell値・formulaを変更しない。
- patchが変更するのはworksheetの列定義、印刷設定、freeze-pane view XMLだけである。
- cell値、formula、style、VBA、workbook relationshipは`sheetx_patch`で書き換えない。
- scan hashが古い場合、対象partがない場合、未対応構造ではpatchを拒否する。
- 構造意図を推測できない場合は、元documentまたはgeneratorで再生成する。

## ライセンス

Apache License 2.0。
