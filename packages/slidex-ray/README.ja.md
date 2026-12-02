# SLIDEX-RAY

[English version](README.md)

SLIDEX-RAYは、PowerPoint `.pptx` の内部構造を読み取り、レイアウト異常を構造化JSON、VS Code Problems、CLI出力、MCP結果として返す拡張機能である。

v0.2では、groupに属さないshapeの位置とサイズについて、限定された修正経路を追加した。Patchごとに元ファイルのhashを検証し、snapshotを保存し、対象OpenXMLのgeometryだけを変更した後、再スキャンとdiffを実行する。新規errorや検証失敗が発生した場合は自動で元へ戻す。

## 利用できる機能

- PowerPointの実際の表示順を解決する。
- shape、text、groupのIDと正規化座標を抽出する。
- 推定文字あふれ、shape overlap、safe margin違反、group child overflowを検出する。
- 非表示スライドを区別して出力する。
- VS Codeからsafe margin修正をプレビューして1件ずつ適用する。
- CLIとMCPから検証済みの`move_shape`・`resize_shape` PatchSetを適用する。
- snapshotから正確な元PPTXを明示的に復元する。
- 2つのscanを解消、残存、新規回帰として比較する。

## 安全な変更範囲

SLIDEX-RAY v0.2が変更できるのは、groupに属さない対象shapeの`x`、`y`、`width`、`height`だけである。

text、font、color、rotation、z-order、group、slide、chart、media、animation、SmartArt、OLE、slide masterは変更しない。古いhash、未許可target、不正な引数、group target、canvas外の結果は、元ファイルを変更せず拒否する。

## VS Codeコマンド

- `SLIDEX-RAY: Scan Active PPTX`
- `SLIDEX-RAY: Scan Workspace`
- `SLIDEX-RAY: Preview Safe-Margin Patch`
- `SLIDEX-RAY: Copy AI Report`
- `SLIDEX-RAY: Save AI Report`

`slidexRay.autoScanOnSave`を有効にすると保存後のPPTX変更でProblemsを更新する。safe margin Quick Fixは、変更内容を表示し、利用者が明示的に承認した場合だけ適用する。

## MCPツール

- `slidex_scan`
- `slidex_scan_workspace`
- `slidex_diff_scans`
- `slidex_apply_patch`
- `slidex_rollback`
- `slidex_heal`

v0.2の`slidex_heal`はPatchを1回だけ実行する。

## CLI

```powershell
node dist/cli.cjs scan .\deck.pptx
node dist/cli.cjs scan .\deck.pptx --json .\reports\scan.json
node dist/cli.cjs diff .\reports\before.json .\reports\after.json
node dist/cli.cjs apply-patch .\reports\scan.json .\patch-set.json
node dist/cli.cjs rollback .\apply-result.json
node dist/cli.cjs heal .\reports\scan.json .\patch-set.json --max-attempts 1
```

## プライバシー

- ネットワーク通信を行わない。
- PPTXをクラウドへ送信しない。
- テレメトリを収集しない。
- OpenXMLのZIP/XML処理をローカルだけで行う。
- 修正snapshotは、保存先指定がない場合はローカルの`.slidex`ディレクトリへ保存する。

## 制限

文字あふれはfont renderingを行わない高速推定であり、結果コードへ`ESTIMATED`を含める。PowerPointとpixel単位で完全一致する描画保証は行わない。未対応PPTX構造はread-onlyのままとする。

## Source

https://github.com/furukawa658/ai-in-the-loop-pack

## License

Apache License 2.0。
