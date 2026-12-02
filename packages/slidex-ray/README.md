# SLIDEX-RAY

SLIDEX-RAYは、AIエージェント向けにPowerPoint `.pptx` の内部構造を読み取り、レイアウト異常を構造化JSONとVS Code Problemsへ返す拡張機能である。

## v0.1でできること

- PowerPointの実際の表示順を解決する。
- shape、text、groupのIDと正規化座標を抽出する。
- 推定文字あふれを検出する。
- shapeの実質的な重なりを検出する。
- スライド外周・セーフマージンへの侵入を検出する。
- group childが親group枠からはみ出す状態を検出する。
- 非表示スライドを区別して出力する。
- CLI、stdio MCP、VS Codeコマンドから同じ診断を取得する。

v0.1は読み取り専用である。スキャンしたPPTXを書き換えない。

## VS Codeコマンド

- `SLIDEX-RAY: Scan Active PPTX`
- `SLIDEX-RAY: Scan Workspace`
- `SLIDEX-RAY: Copy AI Report`
- `SLIDEX-RAY: Save AI Report`

`slidexRay.autoScanOnSave`を有効にすると、保存済みPPTXの変更時にProblemsを更新する。

## MCPツール

- `slidex_scan`: 指定PPTXをスキャンする。
- `slidex_scan_workspace`: ワークスペース配下のPPTXを上限件数までスキャンする。
- `slidex_diff_scans`: 2つの保存済みJSONレポートを比較する。

各異常には次の情報を含める。

- `slideIndex`
- `targetIds`
- `severity`
- `code`
- `message`
- `region`の0.0から1.0正規化座標
- 文字数、行数、重なり率などの`evidence`

## CLI

```powershell
node dist/cli.cjs scan .\deck.pptx
node dist/cli.cjs scan .\deck.pptx --json .\reports\scan.json
node dist/cli.cjs diff .\reports\before.json .\reports\after.json
```

## プライバシー

- ネットワーク通信を行わない。
- PPTXをクラウドへ送信しない。
- テレメトリを収集しない。
- PPTXはローカルZIP/XMLとして読み取る。

## 制限

文字あふれはフォント実寸を測らない高速推定であり、結果コードに`ESTIMATED`を含める。回転、SmartArt、chart、OLE、videoの意味解析、PPTXの自動修正はv0.1の対象外である。

## Source

https://github.com/furukawa658/ai-in-the-loop-pack

## License

Apache License 2.0。
