[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

# PDF-X-RAY

VS Code利用者とAIエージェントは、レビューや配布の前にPDFのフォント、文字境界、白紙ページ、ローカルリンク、メタデータ、画像実効DPIの不具合を検出する必要がある。

PDF-X-RAYはVS Code、CLI、MCPから確定的なローカル検出結果を返す。明確な白紙ページとメタデータだけは対象を限定して修正できる。

## クイックスタート

1. インストールする: `ext install ShunsukeF.pdf-xray`。
2. VS Codeで`.pdf`を開く。
3. **PDF-X-RAY: Scan Active PDF** を実行し、**問題**を確認する。利用可能なら**Apply Safe Repairs**を実行して再スキャンする。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) | [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## PDF-X-RAYを使う理由

PDF生成処理が正常終了しても、CJKフォント未埋め込み、白紙ページ、端末固有のリンク、作者メタデータ、ページ境界付近の文字、低解像度画像の引き伸ばしが発生する場合がある。生成後の見た目だけでは、レビューや配布時に表面化する不具合を見落とす。

PDF-X-RAYは、生成と検証を次のループでつなぐ。

```text
AIエージェントがPDFを生成・編集する
                  |
                  v
PDF-X-RAYスキャン -> 問題パネルと構造化結果
                  |
                  v
AIエージェントが安全な修正を適用する、または元文書を再生成する
                  |
                  v
PDF-X-RAY再スキャン -> 解消・残存・回帰を分類する
```

## AIエージェントと開発者向けの機能

- **VS Code診断:** アクティブPDFまたはワークスペースをスキャンし、問題パネルで検出結果を確認する。
- **構造化MCP結果:** 対応するVS CodeのAIクライアントは、同梱のローカルstdio MCPサーバーから安定ID、位置、根拠、ルール別の結果を受け取れる。
- **CLI・CI/CD検査:** JSONレポートを保存し、ローカル作業または自動パイプラインで修正前後を比較できる。
- **対象を限定した修正:** 白紙ページとメタデータだけを安全に修復し、フォント、レイアウト、リンク、DPIの問題は元文書の修正へ戻す。
- **ローカルで確定的な解析:** VS Code拡張、CLI、MCPサーバーは同じローカル検査エンジンを使い、PDFを外部へ送信しない。

## AIエージェントの操作例

Copilot Agent Modeで次のように依頼する。

> PDFを生成した後に`pdfx_scan`を実行し、安全に修復できる指摘だけを適用して再検査してください。フォント、レイアウト、DPIに関する指摘は元文書の再生成へ戻してください。

次のVS Codeコマンドを利用できる。

- `PDF-X-RAY: Scan Active PDF`
- `PDF-X-RAY: Scan Workspace`
- `PDF-X-RAY: Apply Safe Repairs`
- `PDF-X-RAY: Copy AI Report`
- `PDF-X-RAY: Save AI Report`

## 対応ルール

| ルール | 重大度 | 検出内容 | 修復方針 |
| --- | --- | --- | --- |
| `PDF-001` | Error / Warning | フォント未埋め込み、`/ToUnicode`がないCJKフォント | 対象フォントを報告し、生成元でフォントを埋め込む |
| `PDF-002` | Error | 設定した安全余白外にあるテキスト行列原点 | 生成元で改行・配置を修正する |
| `PDF-003` | Warning | コンテンツストリームがないページ | 複数ページのPDFだけで白紙ページを削除する |
| `PDF-005` | Warning | `file://`、Windowsローカルパス、仮リンク | 注釈の根拠を報告する |
| `PDF-006` | Info | 仮タイトル、作者・作成環境のメタデータ | タイトルを正規化し、個人の作者情報を消去する |
| `PDF-007` | Warning | 変換根拠から算出した実効DPIがしきい値未満の画像 | 寸法とDPIを報告し、画像配置を生成元で直す |

## MCP連携

拡張機能をインストールすると、対応するVS Codeクライアントへローカルstdio MCPサーバーを登録する。次のツールを提供する。

- `pdfx_scan`
- `pdfx_repair`
- `pdfx_scan_workspace`
- `pdfx_diff_scans`

独立したMCPクライアントでは、拡張機能に同梱されたサーバーを起動できる。スキャン時にPDFを外部サービスへアップロードしない。

## CLI

ビルド済みリポジトリから実行する。

```powershell
node dist/cli.cjs scan .\report.pdf
node dist/cli.cjs repair .\report.pdf
node dist/cli.cjs scan .\report.pdf --json report.json --fail-on-error
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

## 想定する利用場面

- AIが生成したレポートを配布・レビュー依頼する前に検証する。
- CJKフォントの未埋め込みをPDF生成環境の外へ出す前に検出する。
- ページ内容を変えず、明確な白紙ページと個人の作者メタデータを削除する。
- MCP対応AIエージェントへ元文書の修正と再スキャンに使う根拠を返す。
- ローカルまたはCI/CDの検証フローへPDF回帰確認を組み込む。

## 安全性と制限

- スキャン時にPDFを外部へ送信せず、ブラウザーで描画しない。
- 自動修復は明確な白紙ページ削除と、タイトル・個人メタデータの正規化だけに限定する。
- フォント埋め込み、段落再配置、全ページ縮小、元文書再生成を推測で実行しない。
- レイアウトと実効DPIはPDF内に保存されたオブジェクト根拠を使って判定する。根拠だけでは判断できない要件は目視レビューが必要である。

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)は、AIが生成した非コード成果物を確定的に検証する拡張機能群である。

不具合報告と機能要望は[GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues)へ起票する。
