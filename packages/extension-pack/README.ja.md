[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![インストール数](https://vsmarketplacebadges.dev/installs/ShunsukeF.ai-in-the-loop-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# AI-IN-THE-LOOP Complete X-RAY Pack

**すべてのX-RAY系列を1回で導入するAIエージェント向け。**

AIエージェントが生成したプレゼンテーション、表計算、文書、PDF、図、MDX、Playwrightテスト、OpenAPI contract、TypeScript Zod schema、Java、C#、Blazor、Rust、Python、Windows/ブラウザUI、GitHub Actions、モックデータ、ローカル障害試験を確定的に検証する完全MCP拡張パックである。

人間が行うのはVS Codeへの拡張インストールと利用承認である。VS Codeはlocal MCP serverを登録するhostにすぎず、主な操作者はmachine-readable reportを消費するAIエージェントである。

## エージェント向けクイックスタート

1. `ShunsukeF.ai-in-the-loop-pack`をインストールし、MCP server利用を承認する。
2. AIエージェントへ登録済みlocal stdio MCP serverを検出させる。
3. エージェントに対象のscan、reportに従った限定修正、再scanを実行させ、人間承認または元source再生成が必要ならevidence付きで停止させる。

指示例:

> 対象を生成または編集した後、対応するAI-IN-THE-LOOP PACK MCP scanを実行する。確定的に許可された変更だけを適用し、再scanしてreportを比較する。未解消または自動化できない指摘はevidenceとして返す。

- [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [English README](README.md)
- [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソース](https://github.com/furukawa658/ai-in-the-loop-pack)

## 用途別X-RAY Packを選ぶ

AIエージェントが全系列を使う場合だけComplete Packを導入する。作業が限定される場合は、次の用途別Packから始める。

| 用途 | Marketplace Pack | 収録系列 |
| --- | --- | --- |
| Office成果物 | [X-RAY Office Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-office-pack) | PowerPoint、Excel、Word、PDF、OCR |
| ドキュメント | [X-RAY Docs Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-docs-pack) | DOCX、Markdown、MDX、Mermaid、draw.io、SVG |
| .NET | [X-RAY .NET Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-dotnet-pack) | C#、ASP.NET Core、EF Core、Blazor |
| Web・APIテスト | [X-RAY Web and API Testing Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-web-api-pack) | TypeScript、accessibility、OpenAPI、Zod、Playwright、mock data、UI |
| CI・レジリエンス | [X-RAY CI and Resilience Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-ci-resilience-pack) | GitHub Actions、mock server、fault injection |

[Java](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray)、[Python](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray)、[Rust](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray)は、言語toolchainと導入作業が異なるため単独拡張のままとする。

## AI向けである理由

Packは、対象作業に合うscanner、generator、verifier、決定論的fault injectorをAIエージェントが選べるよう、21の専門拡張をまとめてインストールする。

DOC-X-RAYとDIAGRAM-X-RAYは、安定したMermaid target ID、content hash、source範囲、heading contextを共有する。AIエージェントは完全に同じblockへ対応する文書指摘と図指摘を相関し、自動修正とAI・人間のreviewを区別できる。

## AIエージェント向け機能

- 21の専門local MCP serverを1回のMarketplace installで導入する。
- DOC-X-RAYの文書evidenceとDIAGRAM-X-RAYのMermaid evidenceを共有block identityで相関する。
- 手動設定なしで対象format別のserverをAIエージェントへ選択させる。
- report契約、review disposition、diff分類、限定修正方針は各製品の責務へ分離する。

## 同梱するエージェントtool

| 製品 | version | install | AIエージェントの役割 |
| --- | --- | --- | --- |
| [MOCK-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | [![MOCK-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.mock-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | [![MOCK-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.mock-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | OpenAPI・Zod・C# DTOから確定的なエッジケースJSON/SQLite fixtureを生成し、fixtureの偏重監査・修復と契約検証付きfixtureサーバーを提供する |
| [SLIDEX-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | [![SLIDEX-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | [![SLIDEX-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.slidex-ray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.slidex-ray) | PowerPoint scan、限定修正、diff、rollback |
| [SHEET-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | [![SHEET-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | [![SHEET-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.sheet-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.sheet-xray) | XLSX・CSV診断 |
| [DOC-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | [![DOC-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | [![DOC-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.doc-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.doc-xray) | DOCX・Markdown構造診断 |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | [![PIPE-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | [![PIPE-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.pipe-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | GitHub Actions static analysis |
| [PDF-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | [![PDF-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | [![PDF-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.pdf-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pdf-xray) | PDF診断と限定修正 |
| [OCR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ocr-xray) | `0.1.0` | 今回新規 | 画像・スキャンPDFのWindows OCR、辞書補正、赤塗りコピー生成 |
| [DIAGRAM-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | [![DIAGRAM-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | [![DIAGRAM-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.diagram-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.diagram-xray) | Mermaid・draw.ioの決定論的生成、構造診断、限定修正 |
| [MDX-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | [![MDX-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | [![MDX-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.mdx-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mdx-xray) | MDX診断と限定修正 |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | [![PLAYWRIGHT-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | [![PLAYWRIGHT-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.playwright-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | Playwright test診断、限定修正、改悪防止 |
| [JAVA-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | [![JAVA-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | [![JAVA-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.java-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.java-xray) | Java 17/21とSpring Boot/JPAの診断・限定source修正 |
| [CSHARP-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | [![CSHARP-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.csharp-xray-analyzer.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | [![CSHARP-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.csharp-xray-analyzer.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | C#、ASP.NET Core、EF Core、IIS、クロスファイルDIの診断と限定source修正 |
| [BLAZOR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | [![BLAZOR-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.blazor-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | [![BLAZOR-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.blazor-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | .NET 10 Blazor診断、限定修正、構成map、impact analysis、scaffold |
| [RUST-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray) | [![RUST-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.rust-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray) | [![RUST-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.rust-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.rust-xray) | Rust AST診断とsource・Cargo.tomlの限定修正 |
| [PYTHON-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray) | [![PYTHON-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.python-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray) | [![PYTHON-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.python-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.python-xray) | Python project map、symbol impact、AI向けscan、coding agent用の限定self-healing |
| [TYPESCRIPT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | [![TYPESCRIPT-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.typescript-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | [![TYPESCRIPT-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.typescript-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | TypeScript project map、symbol impact、cycle・boundary検査、限定修復、report diff |
| [OPENAPI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | [![OPENAPI-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.openapi-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | [![OPENAPI-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.openapi-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | OpenAPI 3.1 scan、限定修正、分割reference、契約drift、runtime probe、context slicing |
| [UI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | [![UI-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | [![UI-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.ui-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | Windows UI Automation・CDP browserのscan、action、diff |
| [A11Y-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | [![A11Y-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.a11y-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | [![A11Y-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.a11y-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | axe-coreによるHTML・CDP accessibility scan、限定修復、probe、report diff |
| [ZOD-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | [![ZOD-X-RAY version](https://vsmarketplacebadges.dev/version/ShunsukeF.zod-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | [![ZOD-X-RAY installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.zod-xray.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | TypeScript Zod schemaのscan、安全なrepair preview、strict LLM JSON Schema、確定的fuzz入力、依存slice |
| [ChaosForge](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | [![ChaosForge version](https://vsmarketplacebadges.dev/version/ShunsukeF.chaos-forge.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | [![ChaosForge installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.chaos-forge.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | CLI、MCP、VS Codeからloopback HTTP/TCP/stream/state/protocol/resourceへ再現可能なfaultを注入する |

## 安全境界

- scanとstatic analysisはlocalで実行する。
- read-only scanは元成果物を変更しない。
- repair対応toolは明示した確定的方針だけを適用する。
- 未対応、曖昧、古いreport、範囲外、未検証の変更では停止する。
- 構造意図を推測できない場合は、元documentまたはgeneratorで再生成する。

## ライセンス

Apache License 2.0。
