# AI-IN-THE-LOOP PACK

[English version](README.md)

AIが生成・編集した成果物を、AI自身が観測・検証・再修正できる形に変換するVS Code拡張・CLI・MCPのモノレポである。

最初の公開対象は **SLIDEX-RAY** とする。v0.1でread-onlyのPPTX scanを公開した。v0.2では、hash検証付きのshape位置・サイズPatch、snapshot復元、再scan、diff、rollback、CLI/MCP操作、safe margin Quick Fixを追加した。v0.3では、トップレベルgroup直下のchild geometryと、限定されたtypography調整へ安全な変更範囲を広げた。

## リポジトリ構成

```text
packages/
  xray-core/       # 共通型、差分、レポート、CLI/MCPの接続契約
  slidex-ray/      # PPTXスキャナとVS Code拡張
  extension-pack/  # 公開済みX-ray拡張を束ねるExtension Pack
docs/              # 設計、リリースゲート、構想整理
icons/             # 対象ごとの承認済みシリーズアイコン
```

## X-Ray共通ループ

```text
scan -> observe -> plan -> apply -> rescan -> diff -> rollback | converge
```

各フェーズの意味は次のとおり。

- `scan`: 対象成果物を決定論的に抽出する。
- `observe`: AIに画像だけでなく、ID、座標、テキスト、依存関係、数値根拠を返す。
- `plan`: 小さな構造化Patchへ変換する。
- `apply`: 対象要素だけへPatchを適用し、変更前状態を保存する。
- `diff`: 解消、残存、新規回帰を分類する。
- `rollback`: 回帰や膨張が判定された場合に直前状態へ戻す。
- `converge`: 重大異常がゼロ、または最大試行回数・人間確認条件へ到達する。

v0.1は `scan` と `diff` を公開した。v0.2では、対象別のoperation allowlist内で`apply`、明示的なrollback、1回だけの`heal`を追加した。v0.3では、同じlifecycleを保ちながらgroup直下childのgeometryとtypography operationを追加した。

## 初期ラインナップ

| 名称 | 対象 | 状態 |
| --- | --- | --- |
| SLIDEX-RAY | `.pptx` | v0.3 |
| SHEET-X-RAY | `.xlsx`, CSV | v0.1 extension release candidate |
| DOC-X-RAY | `.docx`, Markdown; PDF計画中 | v0.1 extension release candidate |
| PIPE-X-RAY | GitHub Actions | v0.1 extension release candidate |
| AI-IN-THE-LOOP PACK | X-ray拡張群 | 個別拡張公開後に配布 |

## 開発コマンド

```powershell
npm install
npm run build
npm run check
npm test
npm run package:slidex-ray
```

## 設計原典

詳細設計と共有会話の構造化内容は次を参照する。

- [製品ロードマップ](docs/product-roadmap.md)
- [AI-IN-THE-LOOP構想設計](docs/ai-in-the-loop-design.md)
- [SlideX-ray Marketplace設計](docs/slidex-ray-marketplace-plan.md)
- [リリースゲート](docs/release-gates.md)

## ライセンス

Apache License 2.0。
