[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

# MDX-X-RAY

`.mdx`文書を編集するVS Code利用者とAIエージェントに対し、MDX-X-RAYはコンパイル失敗、JSX境界の誤り、Frontmatterの不整合、Import切れ、文書リンク切れ、コードフェンスの閉じ忘れをドキュメントビルド前に検出する。

検出結果はVS Codeの問題パネル、CLI、MCPから返す。この版で自動修正できる元ソース変更は、JSX開始タグ直後へ空行を挿入する処理だけである。

## クイックスタート

1. `ext install ShunsukeF.mdx-xray` でインストールする。
2. VS Codeで`.mdx`ファイルを開く。
3. **MDX-X-RAY: Scan Active MDX File** を実行し、**問題**で確認する。利用できるMDX-002のQuick Fixまたは限定修復を適用する。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## MDX-X-RAYを使う理由

MDXはMarkdownとJSXを同じ文書へ記述する。閉じタグの欠落、不正な式、Frontmatterの位置ずれ、コンポーネントImport切れ、エスケープされていない比較演算子は、文書ビルド全体を停止させる。JSXラッパー直後の空行がない場合はビルドが通っても、Markdownが文字列として表示される。

MDX-X-RAYは、編集と検証を次のループでつなぐ。

```text
AIエージェントがMDXを編集する
       |
       v
MDX-X-RAYスキャン -> 問題パネルと構造化結果
       |
       v
エージェントが限定修正または元ソース編集を行う
       |
       v
MDX-X-RAY再スキャン -> 解消・残存・回帰を分類する
```

## 対応ルール

| ルール | 重大度 | 検出内容 | 限定修正 |
| --- | --- | --- | --- |
| `MDX-001` | Error | `@mdx-js/mdx`のコンパイル失敗と元ファイル行・列 | 人間またはエージェントが編集する |
| `MDX-002` | Warning | JSX開始タグ直後にMarkdownへ渡す空行がない状態 | 空行を1行挿入する |
| `MDX-003` | Error | コード外の本文にある未エスケープ`<`、対応しない`{`または`}` | 人間またはエージェントが編集する |
| `MDX-004` | Error | Frontmatterの位置、YAML構文、必須キーの不整合 | 人間またはエージェントが編集する |
| `MDX-005` | Error / Warning | 相対Import切れ、未宣言コンポーネント、未使用Import | 人間またはエージェントが編集する |
| `MDX-006` | Warning | 見出し階層の飛び、アンカー切れ、相対リンク切れ | 人間またはエージェントが編集する |
| `MDX-007` | Error | 閉じられていないコードフェンス | 人間またはエージェントが編集する |

MDXコメントを使うと、直後の行で特定ルールを抑制できる。

```mdx
{/* mdx-ray-ignore MDX-002 */}
<Callout>
**意図的に空行を入れない内容**
</Callout>
```

1行目に書いた抑制コメントはファイル全体へ適用される。

## VS Code連携

次のコマンドを利用できる。

- `MDX-X-RAY: Scan Active MDX File`
- `MDX-X-RAY: Scan Workspace`
- `MDX-X-RAY: Apply Bounded Repairs`
- `MDX-X-RAY: Copy AI Report`
- `MDX-X-RAY: Save AI Report`
- `MDX-X-RAY: Copy MCP Configuration`

検出結果にはルールID、行、列、根拠、修正方針を含む。安全に適用できる場合はPatch候補も含める。`mdxXray.autoScanOnSave`は既定で有効である。

## MCP連携

拡張機能は、対応するVS Codeクライアントへローカルstdio MCPサーバーを登録する。次のツールを提供する。

- `mdxx_scan`
- `mdxx_repair`
- `mdxx_scan_workspace`
- `mdxx_diff_scans`

エージェントから`mdxx_scan`を実行し、依頼範囲の元ソース修正またはMDX-002の限定Patchだけを適用する。再度`mdxx_scan`を実行し、修正前後のレポートがある場合は`mdxx_diff_scans`で比較する。

独立MCPクライアント向け設定は、**MDX-X-RAY: Copy MCP Configuration**からクリップボードへコピーできる。

## CLI

ビルド済みリポジトリから実行する。

```powershell
node dist/cli.cjs scan .\docs
node dist/cli.cjs scan .\docs\guide.mdx --json .\report.json --fail-on-error
node dist/cli.cjs repair .\docs\guide.mdx
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

必須Frontmatterキーは`--required-frontmatter title,description`、フレームワークが供給するコンポーネントは`--global-components Callout,Tabs`で指定する。

## 設定

| 設定 | 既定値 | 用途 |
| --- | --- | --- |
| `mdxXray.autoScanOnSave` | `true` | 保存したMDXを自動スキャンする |
| `mdxXray.maxBytes` | `2097152` | このバイト数を超えるファイルを拒否する |
| `mdxXray.requiredFrontmatterKeys` | `["title"]` | MDX-004で必須とするFrontmatterキー |
| `mdxXray.globalComponents` | `[]` | フレームワーク供給コンポーネントをImport不足判定から除外する |

## 安全性と制限

- スキャン時にMDX元ソースを外部送信せず、Importしたコンポーネントも実行しない。
- 自動修復はMDX-002の空行挿入だけに限定する。
- その他のFrontmatter、JSX構文、Import、見出し、アンカー、リンクの指摘は元ソースを確認して修正する。
- フレームワークが動的に登録するコンポーネントは`mdxXray.globalComponents`へ登録する。
- ソース構造を検査する。フレームワークのビルドやページの画素単位確認を置き換えない。

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)は、AIが生成・編集したプレゼンテーション、表計算、文書、PDF、図、MDX、GitHub Actionsワークフローを確定的に検査する拡張機能群である。

不具合報告と機能要望は[GitHub Issues](https://github.com/furukawa658/ai-in-the-loop-pack/issues)へ起票する。
