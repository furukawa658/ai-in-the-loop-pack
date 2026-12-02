# AI-IN-THE-LOOP PACK

[English version](README.md)

AIが生成・編集した成果物を、AI自身が観測・検証・再修正できる形に変換するVS Code拡張・CLI・MCPのモノレポである。

最初の公開対象は **SLIDEX-RAY** とする。v0.1はPPTXを読み取り専用でスキャンし、スライド表示順、シェイプ座標、テキスト密度、はみ出し、重なり、余白違反を構造化JSONとしてAIへ返す。PPTXの自動書換えはv0.2以降の検証済みPatch経路で追加する。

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

v0.1は `scan` と `diff` をMarketplace公開面に含める。`apply`、`rollback`、`heal` は共通契約だけ先に固定する。

## 初期ラインナップ

| 名称 | 対象 | 状態 |
| --- | --- | --- |
| SLIDEX-RAY | `.pptx` | v0.1実装対象 |
| SHEET-X-RAY | `.xlsx`, CSV | 設計済み、未実装 |
| DOC-X-RAY | `.docx`, PDF, Markdown | 設計済み、未実装 |
| PIPE-X-RAY | GitHub Actions, GitLab CI等 | 設計済み、未実装 |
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
