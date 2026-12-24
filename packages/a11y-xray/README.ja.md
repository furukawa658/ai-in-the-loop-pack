# A11Y-X-RAY

A11Y-X-RAYは、HTMLファイルとローカルのブラウザー画面を検査し、アクセシビリティの根拠をAIエージェントへ返す拡張機能です。axe-coreの結果にフォーカスとID参照の検査を加え、固定の規則ID、セレクター、ソース位置を出力します。

WCAGへの準拠は保証しません。機械で判定できる所見と、人が確認する必要がある範囲を分けて示します。

## ツール

| ツール | 内容 |
| --- | --- |
| `a11yx_scan` | UTF-8のHTMLファイルを検査します。ページのスクリプトは実行しません。 |
| `a11yx_probe` | ループバックのCDP経由で、開いている`localhost`または`file:`のページ1件を表示状態のまま検査します。 |
| `a11yx_repair` | viewportの拡大禁止を解除し、指定された言語を`<html lang>`へ追加します。再検査で新しい所見がない場合だけ書き込みます。 |
| `a11yx_diff_scans` | 解消、残存、新規の所見を分類します。検査モードや条件が異なる報告は比較しません。 |

比較に使う報告は、`a11yx_scan`か`a11yx_probe`の`reportPath`で保存します。

表示中のページを検査するには、ChromeかEdgeを`--remote-debugging-port=9222`と専用の`--user-data-dir`を指定して起動します。

## 規則

| 規則 | 重要度 | 検出内容 |
| --- | --- | --- |
| `A11Y-AXE-<rule>` | axeの影響度に対応 | axe-coreのWCAG 2.0、2.1、2.2のA・AA規則と`tabindex` |
| `A11Y-000` | 警告 | 評価できなかった規則 |
| `A11Y-001` | エラー | `id`の重複 |
| `A11Y-002` | エラー | `label[for]`やARIA属性が存在しない`id`を参照 |
| `A11Y-003` | 警告 | ページ内リンクの移動先がない |
| `A11Y-004` | エラー | 操作部品のroleを持つ要素がフォーカスできない |
| `A11Y-005` | 警告 | `aria-invalid`にエラー文や説明との関連がない |

axe-coreのbest-practice規則を加える場合は、`a11yXray.bestPractice`または`bestPractice: true`を指定します。

## 検査できない範囲

- 静的検査では、スクリプト、外部スタイルシート、レイアウト、色のコントラスト、操作領域の大きさを評価しません。
- iframeの中身は評価しません。
- キーボード操作の順序、代替テキストの意味、スクリーンリーダーの読み上げは人が確認してください。
- JSXやAngularのテンプレートは検査しません。表示中のページを`a11yx_probe`で検査してください。

## CLI

```text
a11y-xray scan page.html
a11y-xray probe --url /customers
a11y-xray repair page.html --lang ja --dry-run
a11y-xray diff base.json target.json
```

`scan`と`probe`は、エラーがあれば終了コード1、実行できなければ2を返します。

axe-core（MPL-2.0）を含む第三者ライセンスは`dist/THIRD_PARTY_NOTICES.txt`に記載しています。
