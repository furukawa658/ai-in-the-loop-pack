# SLIDEX-RAY Marketplace公開設計

## 1. Goal

Marketplaceからインストールしたユーザーが、PowerPointアプリを起動せずにAI向けPPTX診断を得られる状態をv0.1で作る。

## 2. Scope

### 2.1 v0.1で行う

- ZIP内OpenXMLの読み取り。
- `presentation.xml` と `presentation.xml.rels` から表示順を解決する。
- slide XMLのshape、text、groupを再帰走査する。
- group local座標をslide基準の正規化座標へ変換する。
- 文字密度、shape overlap、safe margin、group child overflowを算出する。
- `scan` CLIを提供する。
- stdio MCPのscan/diff toolを提供する。
- VS Code commandとProblemsを提供する。
- JSONレポートを保存するコマンドを提供する。
- 意図的な異常を持つPPTXフィクスチャを使う。

### 2.2 v0.1で行わない

- PPTXの自動保存・書換え。
- OpenXML直接Patch。
- font renderingやPowerPoint本体に依存する完全一致レンダリング。
- SmartArt、chart、OLE、videoの意味解析。
- Extension Pack公開。

## 3. Public Interfaces

### CLI

```powershell
slidex-ray scan .\deck.pptx
slidex-ray scan .\deck.pptx --json .\reports\scan.json
slidex-ray diff .\before.json .\after.json
```

### MCP

- `slidex_scan`
- `slidex_scan_workspace`
- `slidex_diff_scans`

### VS Code commands

- `SLIDEX-RAY: Scan Active PPTX`
- `SLIDEX-RAY: Scan Workspace`
- `SLIDEX-RAY: Copy AI Report`
- `SLIDEX-RAY: Save AI Report`

## 4. Architecture

```text
packages/slidex-ray/src/core/scanner.ts
  -> packages/xray-core/src/diff.ts
  -> CLI
  -> MCP stdio
  -> VS Code extension
```

スキャナはVS Code APIをimportしない。拡張ホストはProblems更新とMCP server定義だけを担当する。

## 5. Detection Baseline

### TEXT_BOX_OVERFLOW_ESTIMATED

- paragraph textを抽出する。
- 最大run font sizeをptとして取得する。
- bodyPr内余白をEMUで取得する。未指定時はbox寸法から既定値を推定する。
- 全角系を1.0、半角英数字を0.55としてeffective text lengthを計算する。
- 必要行数とbox heightから判定する。
- font rendering不一致があるためcodeとmessageにestimatedを含める。

### SHAPE_OVERLAP

- 正規化boxのintersection areaを計算する。
- outer shapeがinner shapeを完全包含し、outerがtextを持たずinnerがtextを持つ場合は背景として除外する。
- slide 70%超の巨大shapeをbackground候補として除外する。
- text同士またはmax overlap ratioが3%超の場合を異常とする。

### SAFE_MARGIN_VIOLATION

- 初期設定はleft/right 5%、top 6%、bottom 7%。
- off-slideはerror、safe margin侵入はwarning。
- full-bleed背景shapeは対象外にする。

### GROUP_CHILD_OVERFLOW

- child slide boxとparent group boxを比較する。
- 0.2%未満の差は丸め誤差として除外する。
- parent外へ突出はerror、枠線接触はwarning。

## 6. Validation

- 最小PPTX ZIPをコードで生成する。
- 文字overflow、overlap、safe margin、group overflow、hidden slideを含める。
- scanner unit testで各codeの件数とtargetIdを確認する。
- display orderをXML file名と異なる順で組み立て、slideIndexが表示順になることを確認する。
- CLI、MCP、extension entrypointは同じScanResultを返す。
- read-onlyのためfixture hashがscan前後で同じことを確認する。
- VSIX package内容からtest、source map、session dataを除外する。

## 7. Marketplace Metadata

- Publisher: `ShunsukeF`
- Extension ID: `slidex-ray`
- Display name: `SLIDEX-RAY`
- Version: `0.1.0`
- Category: `AI`, `Testing`, `Other`
- Icon: `media/slidex-ray.jpg`
- Engine: VS Codeの現行APIに合わせて固定する。
- Untrusted workspace: unsupported。
- Telemetry: なし。
- Network: なし。

## 8. Release Gate

Marketplace公開条件は次のすべてとする。

1. build、check、testが成功。
2. VSIX package content checkが成功。
3. VSIXをローカルへインストールし、commandとMCP providerを確認。
4. 公開README、アイコン、repository URL、licenseを確認。
5. `vscode-v0.1.0` tag、GitHub Release、Marketplace公開Workflowが成功。
