[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE.txt)

# SLIDEX-RAY

VS Code利用者、CI、AIエージェントは、PowerPoint `.pptx` のはみ出し、重なり、範囲超過、group childの不具合を描画結果だけに頼らず検出する必要がある。

SLIDEX-RAYは決定論的な構造検出結果を返し、OpenXMLの位置・サイズ・文字組みを対象限定で修正し、再スキャンとrollbackで確認できる。

## クイックスタート

1. インストールする: `ext install ShunsukeF.slidex-ray`。
2. VS Codeで`.pptx`を開く。
3. **SLIDEX-RAY: Scan Active PPTX** を実行し、**問題**を確認する。確認済みpatchの適用後は再スキャンする。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## 解決する課題

生成されたスライドには、文字のはみ出し、図形の重なり、余白違反、親groupから子図形が外れる問題が発生する。SLIDEX-RAYは内部構造を検出結果として返し、検証対象を限定した小さなpatchを適用する。元ファイルは検証成功まで復元可能な状態に保つ。

1. **scan:** 表示順、shape ID、正規化座標、文字metrics、group、異常を抽出する。
2. **patch:** 明示的な許可リストに含まれるoperationだけを適用する。
3. **verify:** 再scanと差分分類を行い、新規errorや検証失敗があればrollbackする。

## 計測した性能

SLIDEX-RAY 0.4.0は、読み取り専用のPPTX ZIP/XML走査、shape/group geometry、text metrics、異常抽出を同梱Rust/WASMコアへ移した。patch適用、snapshot、rollback、CLI、MCP、VS Code workflowはTypeScriptのまま維持する。

Windows 11、Intel Core Ultra 5 235U、測定30回の条件で、25 slide・7,500 shapeのPPTXは中央値609.607msから138.565msへ77.3%短縮し、4.40倍になった。p95は834.725msから179.156ms、最大RSSは275,512KBから219,392KBへ20.4%減少した。最適化済みWASMは189,413byteである。0.4.0 VSIXは約405KBで、WASM同梱後も0.3.2より約9.7%小さい。

1,000 shapeでは78.203msから18.142msへ76.8%短縮し、slide、shape、group、text metrics、anomalyの正規化出力を維持した。`npm run benchmark:native --workspace slidex-ray`で再現できる。測定条件は[検証記録](../../docs/pptx-native-feasibility.md)に記載している。

## 利用できる機能

- PowerPointの表示順を解決し、非表示スライドを分離して出力する。
- 推定文字あふれ、shape overlap、safe margin違反、group child overflowを検出する。
- shape、group、座標、text、異常の根拠をJSON、VS Code Problems、CLI、MCPで返す。
- VS Codeでsafe margin修正をpreviewし、利用者の明示的な確認後だけ適用する。
- `move_shape`、`resize_shape`でトップレベルshapeの位置・サイズを修正する。
- `move_group_child`、`resize_group_child`でトップレベルgroup直下の子shapeを修正する。
- `set_text_autofit`、`shrink_font_size`で文字の収まりを安全に調整する。
- 修正前後を`resolved`、`persisted`、`regressed`へ分類し、snapshotから元PPTXを完全復元する。

## 安全な変更範囲

Patchごとに元PPTXのSHA-256 hashを検証し、指定されたsnapshotを保存して許可済みOpenXML属性だけを変更する。再scan後に回帰が生じた場合はrollbackする。

| 対象 | 許可するoperation | 制約 |
| --- | --- | --- |
| トップレベルshape | `move_shape`, `resize_shape` | 正規化座標は有限値、サイズは正、slide範囲内 |
| group直下のchild | `move_group_child`, `resize_group_child` | トップレベルgroupだけ、親の`chOff/chExt`範囲内、nested groupはread-only |
| トップレベルtext shape | `set_text_autofit`, `shrink_font_size` | `fontScale`は50〜100%、行間削減は0〜20%、font下限は6〜72pt |
| 変更禁止 | text、font family、color、rotation、z-order、chart、media、SmartArt、OLE、animation、slide構造、master | 変更しない |

group childの座標系は次を指定する。

- `coordinateSpace: "slide"`: 既存shape Patchと同じ正規化slide座標。
- `coordinateSpace: "group_local"`: 親groupのローカル座標系におけるEMU値。

不正な引数、古いhash、未対応target、nested group、範囲外結果は、元ファイルを変更せず拒否する。`set_text_autofit`は既存のrun font sizeを保持する。`shrink_font_size`は全runの縮小後サイズを先に検査し、1つでも下限未満になれば何も書き換えない。既定のfont下限は10ptである。

## VS Codeコマンド

- `SLIDEX-RAY: Scan Active PPTX`
- `SLIDEX-RAY: Scan Workspace`
- `SLIDEX-RAY: Preview Safe-Margin Patch`
- `SLIDEX-RAY: Copy AI Report`
- `SLIDEX-RAY: Save AI Report`

`slidexRay.autoScanOnSave`を有効にすると保存後のPPTX変更でProblemsを更新する。safe margin Quick Fixはpatch内容をpreviewし、利用者の明示的な確認後だけ適用する。

## MCPツール

- `slidex_scan`
- `slidex_scan_workspace`
- `slidex_diff_scans`
- `slidex_apply_patch`
- `slidex_rollback`
- `slidex_heal`

拡張機能をインストールするとVS Codeへlocal MCP serverが登録される。単独クライアントでは、インストール済みまたはbuild済みの`dist/mcp.cjs`を`node`で起動する。`slidex_heal`は1回の明示的なpatch attemptに制限する。

## CLI

```powershell
node dist/cli.cjs scan .\deck.pptx
node dist/cli.cjs scan .\deck.pptx --json .\reports\scan.json
node dist/cli.cjs diff .\reports\before.json .\reports\after.json
node dist/cli.cjs apply-patch .\reports\scan.json .\patch-set.json
node dist/cli.cjs rollback .\apply-result.json
node dist/cli.cjs heal .\reports\scan.json .\patch-set.json --max-attempts 1
```

## プライバシーと制限

- ネットワーク通信、upload、telemetryは行わない。
- OpenXMLのZIP/XML処理はlocalだけで行う。
- snapshotは保存先指定がない場合、localの`.slidex`へ保存する。
- 文字あふれはfont renderingを使わない高速推定で、結果へ`ESTIMATED`を示す。
- PowerPoint描画とのpixel単位の完全一致は保証しない。
- 未対応のPPTX構造はread-onlyのままとする。

## SourceとLicense

Source: https://github.com/furukawa658/ai-in-the-loop-pack

Apache License 2.0。
