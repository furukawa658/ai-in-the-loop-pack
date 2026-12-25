[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# AI-IN-THE-LOOP Complete X-RAY Pack

**VS Code上で全X-RAY系列を使い、コードと非コード成果物を生成・編集・検証するAIエージェント向け。**

AI-IN-THE-LOOP PACKは、AIエージェント用のMCPツールスイートである。生成したプレゼンテーション、表計算、文書、PDF、図、MDX、Playwrightテスト、OpenAPI contract、TypeScript Zod schema、Java source、C# source、Blazor source、Rust source、Python source、Windows/ブラウザUI、GitHub Actions workflowを、描画結果や手作業へ依存しない確定的で機械可読な根拠へ変換する。ChaosForgeは、HTTP、stream、state、protocol、resource境界の再現可能なlocal障害を加え、agentが同じrequest sequenceで修正を検証できるようにする。

人間が行うのは拡張機能のインストールと利用承認である。以後の主な操作者はAIエージェントである。

## エージェント向けクイックスタート

1. VS Codeへ`ShunsukeF.ai-in-the-loop-pack`をインストールし、利用を承認する。
2. 同梱21拡張が登録したローカルstdio MCPサーバーをAIエージェントへ検出させる。
3. エージェントへ対象のscan、構造化結果の解釈、許可された修正、再scan、停止条件の判定を指示する。

指示例:

> 指定した成果物を生成後、対応するX-ray toolでscanする。reportが許可する指摘だけを修正し、再scanする。元ソース再生成または人間承認が必要な項目は停止して根拠を報告する。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [English README](README.md)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

AGENT GUARD PACKは廃止した。構造ガード、ContextTrim、Hyogiは、既存の[`ShunsukeF.shintoghi`](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.shintoghi)拡張機能から導入する。

## 用途別X-RAY Pack

繰り返す作業単位で導入対象を選ぶ。言語別X-RAYは、その言語のtoolchainを使う場合だけ個別導入する。

| 作業単位 | 導入するPack |
| --- | --- |
| Office成果物 | [X-RAY Office Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-office-pack) |
| 文書・図表 | [X-RAY Docs Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-docs-pack) |
| .NET・Blazor | [X-RAY .NET Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-dotnet-pack) |
| Web・APIテスト | [X-RAY Web and API Testing Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-web-api-pack) |
| CI・レジリエンス | [X-RAY CI and Resilience Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-ci-resilience-pack) |
| 全X-RAY系列 | [AI-IN-THE-LOOP Complete X-RAY Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack) |

Java-X-RAY、Python-X-RAY、Rust-X-RAYは単独拡張として利用できる。DOCKER-X-RAYはDockerfileをビルド前に検査する単独拡張である。

## エージェントループ

```text
生成または編集
  -> X-ray scan
  -> 機械可読なfinding
  -> 対象限定修正または元ソース再生成
  -> 再scan
  -> diff
  -> rollback、停止、収束
```

各reportは安定ID、位置、重大度、rule別evidence、構造化された修正入力を返す。前後差分は解消、残存、回帰へ分類する。破壊的または曖昧な修正は推測せず、元ソース再生成や明示承認が必要な場合はevidenceを残して停止する。

DOC-X-RAYとDIAGRAM-X-RAYは、Markdown内の同じMermaid blockへ一致するtarget ID、content hash、source範囲、直前headingを返す。AIエージェントは文書構造のfindingと図のsyntax・relationship findingを直接相関し、推測なしでレビュー対象を絞り込める。

## 同梱MCPツール

| 製品 | AIエージェントの入力 | 主なMCPツール |
| --- | --- | --- |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | `.pptx` | `slidex_scan`、`slidex_scan_workspace`、`slidex_apply_patch`、`slidex_heal`、`slidex_diff_scans`、`slidex_rollback` |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | `.xlsx`、`.csv` | `sheetx_scan`、`sheetx_scan_workspace`、`sheetx_diff_scans` |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | `.docx`、Markdown | `docx_scan`、`docx_scan_workspace`、`docx_read_slice`、`docx_handoff`、`docx_diff_scans` |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | GitHub Actions YAML | `pipex_scan`、`pipex_scan_workspace`、`pipex_diff_scans`、`pipex_explain_rule`、`pipex_trace_dependency` |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | `.pdf` | `pdfx_scan`、`pdfx_repair`、`pdfx_scan_workspace`、`pdfx_diff_scans` |
| [OCR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray) | スクリーンショット・クリップボード画像・スキャンPDF | `ocrx_read`、`ocrx_scan`、`ocrx_heal`、`ocrx_glossary` |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | Mermaid、draw.io、SVG、Markdown | `diagramx_compose`、`diagramx_scan`、`diagramx_repair`、`diagramx_scan_workspace`、`diagramx_diff_scans` |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | `.mdx` | `mdxx_scan`、`mdxx_repair`、`mdxx_scan_workspace`、`mdxx_diff_scans` |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | Playwright `*.spec.*`、`*.test.*` | `pwx_scan`、`pwx_repair`、`pwx_scan_workspace`、`pwx_diff_scans` |
| [JAVA-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | `.java` | `javax_scan`、`javax_repair`、`javax_scan_workspace`、`javax_diff_scans`、`javax_explain_rule` |
| [CSHARP-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | `.cs`、`.csproj`、`web.config` | `csx_scan`、`csx_repair`、`csx_scan_project`、`csx_inspect_structure`、`csx_diff_scans` |
| [BLAZOR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | `.razor`、`.razor.cs`、`.razor.css`、`Program.cs` | `blazorx_scan`、`blazorx_heal`、`blazorx_map`、`blazorx_impact`、`blazorx_scaffold` |
| [RUST-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray) | `.rs`、`Cargo.toml` | `rust_scan`、`rust_heal` |
| [PYTHON-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray) | `.py` | `pythonx_map`、`pythonx_impact`、`pythonx_scaffold`、`pythonx_scan`、`pythonx_heal` |
| [TYPESCRIPT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | `.ts`、`.tsx`、`.mts`、`.cts` | `typescriptx_map`、`typescriptx_impact`、`typescriptx_scan`、`typescriptx_heal`、`typescriptx_diff_scans` |
| [DOCKER-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.docker-xray) | `Dockerfile`、`Containerfile` | `dockerx_scan`、`dockerx_scan_workspace`、`dockerx_diff_scans`、`dockerx_explain_rule` |
| [OPENAPI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | OpenAPI 3.1 YAML・JSON | `openapi_scan`、`openapi_heal`、`openapi_scan_project`、`openapi_check_drift`、`openapi_probe`、`openapi_slice` |
| [UI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | Windows UI Automation・CDPブラウザUI | `ui_scan`、`ui_act` |
| [A11Y-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | HTML・local browser page | `a11yx_scan`、`a11yx_probe`、`a11yx_repair`、`a11yx_diff_scans` |
| [ZOD-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | TypeScript Zod schema | `zod_scan`、`zod_heal`、`zod_preview`、`zod_fuzz`、`zod_compile_llm_schema`、`zod_slice` |
| [MOCK-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | OpenAPI・Zod・C# DTO schemaと`*.fixtures.json` | `generate_edge_fixtures`、`audit_test_data`、`heal_test_fixtures`、`start_edge_mock_server`、`stop_edge_mock_server` |
| [ChaosForge](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | local HTTP(S)、mock route、timing、stream、protocol、auth、state、resource境界 | `start_chaos_proxy`、`set_chaos_rule`、`get_chaos_events`、`stop_chaos_proxy` |

## エージェントが受け取る情報

- 形式が保持するartifact、block、shape、cell、page、node、job、findingの安定ID。
- DOC-X-RAYからDIAGRAM-X-RAYへ共有するtarget ID、content hash、source範囲、heading context。
- screenshotだけではない、元資料上の位置と数値・構造evidence。
- rule ID、重大度、review disposition、修正可否、対象を限定したpatch入力。
- 解消、残存、回帰を判定する前後report比較。
- エージェント修正、元ソース再生成、人間確認の境界。

## 安全モデル

scanはlocalで実行する。read-only toolは元成果物を変更しない。repair toolは明示したallowlistだけを受け付け、古いreport、未対応target、範囲外mutationを拒否する。rollbackに対応する製品では、回帰した検証結果から元byteを復元できる。

## リポジトリ

```text
packages/
  xray-core/       # 共通report、diff、CLI、MCP契約
  slidex-ray/      # PPTX scanと限定修正
  sheet-xray/      # XLSX・CSV診断
  doc-xray/        # DOCX・Markdown診断
  pipe-xray/       # GitHub Actions解析
  pdf-xray/        # PDF診断と限定修正
  ocr-xray/        # 画像・スキャンPDFのWindows OCR
  diagram-xray/    # Mermaid・draw.ioの決定論的生成、診断、限定修正
  mdx-xray/        # MDX診断と限定修正
  playwright-xray/ # Playwright test診断と限定修正
  java-xray/       # Java 17/21・Spring Boot/JPA診断
  csharp-xray/     # C#・ASP.NET Core・EF Core・IIS診断
  blazor-xray/     # Blazor scan・topology・impact・repair・scaffold
  rust-xray/       # Rust AST診断と限定修正
  python-xray/     # Python構造map・影響・scan・限定修正
  typescript-xray/ # TypeScript構造map・影響・scan・限定修正
  docker-xray/     # Dockerfileの固定漏れ・ビルドコンテキスト・ステージ参照の事前検査（単独拡張）
  openapi-xray/    # OpenAPI 3.1・契約drift・限定修正
  zod-xray/        # TypeScript Zod診断・確定的schema tool
  ui-xray/         # Windows UIA・ブラウザCDPのscan/action/diff
  a11y-xray/       # HTML・browser accessibilityのscan/repair/diff
  mock-xray/       # 確定的fixtureとtest-data chaos
  chaos-forge/     # 確定的HTTP/TCP/state fault injection
  extension-pack/  # 21拡張をまとめるMarketplace Pack
```

## 開発コマンド

```powershell
npm install
npm run check
npm test
```

## ライセンス

Apache License 2.0。
