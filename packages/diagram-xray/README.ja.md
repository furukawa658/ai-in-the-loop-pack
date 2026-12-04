[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

# DIAGRAM-X-RAY

VS Code利用者とAIエージェントは、描画やレビューの前にMermaidの構文リスク、重複ノードID、過密なflow、SVGの文字境界・ラベル重なりを検出する必要がある。

DIAGRAM-X-RAYはVS Code、CLI、MCPから確定的な検出結果を返す。対応するMermaidソースだけを対象限定で修正できる。

## クイックスタート

1. インストールする: `ext install ShunsukeF.diagram-xray`。
2. VS CodeでMermaid、Markdown、SVGソースを開く。
3. **DIAGRAM-X-RAY: Scan Active Diagram** を実行し、**問題**を確認する。利用可能なMermaidの限定修正後は再スキャンする。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## DIAGRAM-X-RAYを使う理由

AIエージェントは、一見正しい図のソースへ、未クォートの`User / Admin`ラベル、重複ノードID、誤った矢印、過密な`LR`フロー、viewBox外のSVGラベル、重なる文字を含める場合がある。生成処理が完了しても、文書レビューが遅れる原因になる。

DIAGRAM-X-RAYは、生成と検証を次のループでつなぐ。

```text
AIエージェントがMermaidまたはSVGを生成・編集する
                  |
                  v
DIAGRAM-X-RAYスキャン -> 問題パネルと構造化結果
                  |
                  v
AIエージェントが限定修正を適用する、または元ソースを再生成する
                  |
                  v
DIAGRAM-X-RAY再スキャン -> 解消・残存・回帰を分類する
```

## AIエージェントと開発者向けの機能

- **VS Code診断:** アクティブな図またはワークスペースをスキャンし、問題パネルで検出結果を確認する。
- **構造化MCP結果:** 対応するVS CodeのAIクライアントは、同梱のローカルstdio MCPサーバーから安定ID、位置、根拠、ルール別の結果を受け取れる。
- **CLI・CI/CD検査:** JSONレポートを保存し、自動パイプラインで修正前後を比較できる。
- **対象を限定した修正:** Mermaidの対象ラベルをクォートし、対応する矢印や宣言を正規化する。ID参照とSVG座標は人間確認または元ソース再生成へ戻す。
- **ローカルで確定的な解析:** MermaidとSVGをブラウザー描画や外部送信なしでスキャンする。

## AIエージェントの操作例

Copilot Agent Modeで次のように依頼する。

> アーキテクチャ図を生成した後に`diagramx_scan`を実行し、DIAGRAM-X-RAYの限定修正だけを適用して再検査してください。人間確認が必要な指摘は変更せず報告してください。

次のVS Codeコマンドを利用できる。

- `DIAGRAM-X-RAY: Scan Active Diagram`
- `DIAGRAM-X-RAY: Scan Workspace`
- `DIAGRAM-X-RAY: Apply Bounded Repairs`
- `DIAGRAM-X-RAY: Copy AI Report`
- `DIAGRAM-X-RAY: Save AI Report`

`diagramXray.autoScanOnSave`は既定で有効である。

## 対応ルール

| ルール | 重大度 | 検出内容 | 限定修正 |
| --- | --- | --- | --- |
| `DIAG-001` | Error | クォートが必要なMermaidラベル | 対象ラベルだけをクォートする |
| `DIAG-002` | Warning | 1つの図にある重複ノードID | 人間確認し、ID参照を推測しない |
| `DIAG-003` | Warning | はみ出す可能性がある過密な`LR`フローチャート | 人間確認する |
| `DIAG-004` | Error / Info | 誤った矢印、レガシー`graph`宣言 | 対応する矢印と宣言を正規化する |
| `DIAG-005` | Error | viewBox外へ出ると推定されるSVG文字 | 人間確認または元ソース再生成へ戻す |
| `DIAG-006` | Warning | 推定範囲が重なるSVGラベル | 人間確認または元ソース再生成へ戻す |

## MCP連携

拡張機能をインストールすると、対応するVS Codeクライアントへローカルstdio MCPサーバーを登録する。次のツールを提供する。

- `diagramx_scan`
- `diagramx_repair`
- `diagramx_scan_workspace`
- `diagramx_diff_scans`

独立したMCPクライアントでは、拡張機能に同梱されたサーバーを起動できる。`diagramx_repair`はMermaid・Markdownソースだけへ使い、SVGのレイアウト指摘は元ソースで修正する。

## CLI

ビルド済みリポジトリから実行する。

```powershell
node dist/cli.cjs scan .\architecture.mmd
node dist/cli.cjs repair .\architecture.mmd
node dist/cli.cjs scan .\diagram.svg --json report.json --fail-on-error
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

## 想定する利用場面

- AIが生成したMermaidを設計書・運用文書へ埋め込む前に検証する。
- 複雑なフローチャートで、重複IDと問題になり得るラベルを描画前に検出する。
- ブラウザーを開かず、生成SVGの文字境界とラベル重なりを確認する。
- MCP対応AIエージェントに限定した元ソース修正と再検査を実行させる。
- マージや文書納品の前に生成した図を検証する。

## 安全性と制限

- スキャン時に図のソースを外部へ送信せず、ブラウザーで描画しない。
- Mermaidの修正は、確定的なラベルクォートと対応する矢印・宣言正規化だけに限定する。
- ノードID、関係先、SVG座標を推測で作成・変更しない。
- SVGの文字境界は保存済みジオメトリとフォント仮定に基づく推定であり、最終レンダリングでの画素単位確認には最終表示環境を使う。

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)は、AIが生成した非コード成果物を確定的に検証する拡張機能群である。

不具合報告と機能要望は[GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues)へ起票する。
