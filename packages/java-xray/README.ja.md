[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

# JAVA-X-RAY

Java 17/21とSpring Boot 3/JPAのコードを生成・編集するVS Code利用者とAIエージェント向けの静的検査拡張である。コンパイルは通るが、本番負荷、並行処理、永続化、アーキテクチャレビューで露呈する欠陥を検出する。

JDK、Maven、Gradleのビルドを起動せず、Javaソースをローカルで解析する。検出結果はVS Codeの問題パネル、CLI、MCPへ返す。自動修復は意味を変えないと判断できる限定パターンだけを適用する。

## クイックスタート

1. `ext install ShunsukeF.java-xray`でインストールする。
2. `.java`ファイルまたはJava workspaceをVS Codeで開く。
3. **JAVA-X-RAY: Scan Active Java File**または**JAVA-X-RAY: Scan Workspace**を実行し、問題パネルを確認する。
4. 対応ルールだけを対象に**JAVA-X-RAY: Apply Bounded Repairs**を実行し、再スキャンする。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

## 検出ルール

| ルール | 重大度 | 検出対象 | 自動修復 |
| --- | --- | --- | --- |
| `JAVA-000` | Error / Warning | sourceを解析できない状態、ファイル数・深さ上限によるdirectory scan打切り | 変更せずreportを返す。打切り時のdirectory repairは拒否する |
| `JAVA-001` | Error | try-with-resources外で生成した`AutoCloseable`、未限定の`Files.lines`、`walk`、`list`、`find` | エージェントまたは人が修正する |
| `JAVA-002` | Error / Warning | 空のcatch、直接的な`printStackTrace`、原因例外を失う再throw | catch変数を原因引数へ追加する |
| `JAVA-003` | Error / Warning | private/finalの`@Transactional`、自己呼出し、ループ内repository呼出し | 構造化された修復指示だけを返す |
| `JAVA-004` | Error | Spring singletonの可変フィールド、保持した`SimpleDateFormat` | 構造化された修復指示だけを返す |
| `JAVA-005` | Warning | `Optional<T>`のフィールド・引数、ガードなし`.get()` | 既知の`Optional`変数を`.orElseThrow()`へ置換する |
| `JAVA-006` | Error | SQL/JPQL連結、Lombok `toString()`からのEntity情報露出 | `@ToString.Exclude`と不足importを追加する |
| `JAVA-007` | Error / Warning | ControllerからRepositoryへの直接依存、逆方向依存、EntityのAPI露出、パッケージ循環 | 構造化された修復指示だけを返す |

`java-parser`で構文を検証し、ソース位置、クラス、フィールド、メソッド、アノテーション、import、packageを組み合わせて判定する。Javaコンパイル、IDEの型解決、フレームワーク実行時の挙動、専門的なセキュリティレビューの代替にはならない。

## VS Code

次のコマンドを利用できる。

- `JAVA-X-RAY: Scan Active Java File`
- `JAVA-X-RAY: Scan Workspace`
- `JAVA-X-RAY: Apply Bounded Repairs`
- `JAVA-X-RAY: Copy MCP Configuration`

workspace scanは`.java`を再帰走査し、`.git`、`.gradle`、`node_modules`、`target`、`build`、`dist`、`out`、`bin`を除外する。Javaファイルの保存後は既定でscanする。repairは編集後に再scanし、新しいfindingが現れた場合は元のsourceへ戻す。file数またはtraversal深さの上限へ到達したdirectory scanでは、部分的なrepairを実行せず停止する。

| 設定 | 既定値 | 用途 |
| --- | --- | --- |
| `javaXray.autoScanOnSave` | `true` | Javaファイル保存後のscan |
| `javaXray.maxBytes` | `2097152` | 1ファイルの最大bytes |
| `javaXray.maxFiles` | `200` | directory scanの最大ファイル数 |

## MCP

対応するVS Code clientへlocal stdio MCP serverを登録する。次のtoolを提供する。

- `javax_scan`
- `javax_repair`
- `javax_scan_workspace`
- `javax_diff_scans`
- `javax_explain_rule`

scan結果はrule ID、重大度、source位置、evidence、修復指示を返す。AIエージェントは依頼された限定修正だけを適用し、再度`javax_scan`を実行する。前後reportがある場合は`javax_diff_scans`で解消・残存・回帰を確認する。

## CLI

リポジトリをbuildした状態では次のコマンドを使う。

```powershell
node dist/cli.cjs scan .\src\main\java
node dist/cli.cjs scan .\Service.java --json .\report.json --fail-on-error
node dist/cli.cjs repair .\AccountEntity.java
node dist/cli.cjs diff .\before.json .\after.json --fail-on-regressed
```

## 安全性と制限

- scan、repair、reportはlocal sourceに対して動作し、Java applicationを実行しない。
- AST/CSTに基づく決定論的な静的検査であり、compilerと同等の型解析ではない。
- 自動修復は原因例外、既知の`Optional.get()`、Lombokの`@ToString.Exclude`だけに限定する。
- resource lifetime、transaction境界、package cycle、動的SQL、DTO設計、依存逆転にはAIエージェントまたは人の確認が必要である。
- frameworkが動的に生成する型やimportがあるprojectでは、cross-file findingの解釈をproject固有に確認する。

## AI-IN-THE-LOOP PACK

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)へ同梱する。文書、Office、PDF、図、MDX、CI workflowの生成物に加え、Java sourceも同じ検証loopで扱える。
