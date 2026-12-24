# TYPESCRIPT-X-RAY

AIコーディングエージェント向けに、TypeScriptのプロジェクトマップ、影響範囲分析、決定的なソース検査を提供します。`tsc`やESLintを補完し、同じ診断は繰り返しません。

[English](README.md)

処理はすべてローカルで完結します。対象コードはTypeScript Compiler APIで解析し、実行しません。

## ツール

| MCPツール | 返す内容 |
| --- | --- |
| `typescriptx_map` | パッケージ、フレームワークの手掛かり、export、import、トップレベルのシンボル、実行時の循環import |
| `typescriptx_impact` | 参照、呼び出し元、依存ファイル、関連テスト、編集を収めるべき行範囲 |
| `typescriptx_scan` | 検出結果と、各パッケージの公開API |
| `typescriptx_heal` | 範囲を限定した修復。再スキャンで検証し、悪化した場合は元に戻す |
| `typescriptx_diff_scans` | 解消、残存、新規の検出結果と、追加、削除、変更されたexport |

## ルール

| コード | 検出内容 | 自動修復 |
| --- | --- | --- |
| TS-000 | 構文エラー。そのファイルの解析は打ち切る | なし |
| TS-001 | 実行時の循環import。型だけのimportと動的importは除く | `verbatimModuleSyntax`が有効な場合、型だけで使う辺に`import type`を付ける |
| TS-002 | パッケージ境界を越える相対import | なし |
| TS-003 | 相手の`exports`が公開していないサブパスのimport | なし |
| TS-101 | Reactのeffectがリスナーやintervalを登録し、cleanupを返さない | `window`・`document`の固定されたハンドラーと、`const`で受けたinterval IDにcleanupを追加する |
| TS-102 | Reactのstateである配列、オブジェクト、`Map`、`Set`の直接変更 | なし |
| TS-201 | 終わらないストリームやintervalを解放しないAngularのコンポーネントまたはディレクティブ | なし |

## コマンド

- TYPESCRIPT-X-RAY: Scan Workspace
- TYPESCRIPT-X-RAY: Show Project Map
- TYPESCRIPT-X-RAY: Show Symbol Impact
- TYPESCRIPT-X-RAY: Apply Safe Repairs（書き込み前に確認します）
- TYPESCRIPT-X-RAY: Copy Latest AI Report

## 制限と停止条件

- 対象は`.ts`、`.tsx`、`.mts`、`.cts`です。型定義ファイル、隠しディレクトリ、`node_modules`、ビルド出力は除きます。
- 4,000ファイルを超えるとエラーで停止します。対象ディレクトリを絞ってください。2MBを超えるファイルは読み飛ばし、`limitations`に記録します。
- Angularのテンプレート、文字列による参照、実行時のリフレクションは解析しません。
- 公開APIの差分は宣言された型注釈を比較します。推論される型は展開しません。
- 検出がないことは、欠陥がないことの証明ではありません。
- 古い`expectedHash`を指定した修復は拒否し、UTF-8でないファイルは変更しません。テストは実行しないため、修復後に`tsc`とテストを実行してください。
