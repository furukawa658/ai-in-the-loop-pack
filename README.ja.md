[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# AI-IN-THE-LOOP PACK

VS Code利用者とAIエージェントは、生成したプレゼンテーション、表計算、文書、PDF、図、C#、MDX、Playwrightテスト、GitHub Actionsの構造・実行時・依存関係・メタデータの不具合を検証する必要がある。

9つのX-ray拡張をまとめて導入し、確定的なスキャン、構造化された検出結果、対象を限定した修正フローを使い、再スキャンで結果を確認できる。

## クイックスタート

1. Packをインストールする: `ext install ShunsukeF.ai-in-the-loop-pack`。
2. VS Codeで対象ファイルを開く。
3. 対応するX-rayスキャンコマンドを実行し、**問題**を確認する。対応する修正後は再スキャンする。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [English README](README.md)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

## リポジトリ構成

```text
packages/
  xray-core/       # 共通型、差分、レポート、CLI/MCPの接続契約
  slidex-ray/      # PPTXスキャナとVS Code拡張
  playwright-xray/ # PlaywrightテストスキャナとVS Code拡張
  csharp-xray/     # C#・.NET静的スキャナとVS Code拡張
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

## Marketplace公開状態

| 名称 | バージョン | 対象 | 公開状態 |
| --- | --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | `0.3.2` | `.pptx` | 公開済み。位置・サイズ・文字組みを対象限定で修正 |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | `0.1.4` | `.xlsx`、CSV | 公開済み。読み取り専用の表計算診断 |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `0.2.0` | `.docx`、Markdown | 公開済み。Rust/WASMのDOCX抽出とTypeScriptのMarkdown診断 |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | `0.2.2` | GitHub Actions | 公開済み。workflow診断と依存関係追跡 |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | `0.1.2` | `.pdf` | 公開済み。診断とメタデータ・白紙ページの対象限定修正 |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | `0.1.2` | Mermaid、SVG | 公開済み。診断とMermaidの対象限定修正 |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | `0.1.0` | `.mdx` | 診断とJSX空行の限定修正 |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | `0.1.0` | `*.spec.*`、`*.test.*` | Playwrightテストの静的診断と限定修正 |
| [CSHARP-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray) | `0.1.0` | `.cs`、`.csproj`、`web.config` | C#・ASP.NET Core・EF Core・IISとDI依存の静的診断、限定修正 |
| [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | `0.8.0` | 上記すべて | 9つのX-ray拡張をまとめて導入 |

## 開発コマンド

```powershell
npm install
npm run build
npm run check
npm test
npm run package:slidex-ray
npm run package:csharp-xray
```

## 設計原典

詳細設計と共有会話の構造化内容は次を参照する。

- [製品ロードマップ](docs/product-roadmap.md)
- [AI-IN-THE-LOOP構想設計](docs/ai-in-the-loop-design.md)
- [SlideX-ray Marketplace設計](docs/slidex-ray-marketplace-plan.md)
- [リリースゲート](docs/release-gates.md)

## ライセンス

Apache License 2.0。
