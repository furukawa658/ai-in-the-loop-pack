[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-dotnet-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-dotnet-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-dotnet-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-dotnet-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# X-RAY .NET Pack

**C#、ASP.NET Core、Blazorを生成・確認・安全に修復するAI agent向け。**

CSHARP-X-RAYとBLAZOR-X-RAYを1回で導入する。バックエンドのC#、依存性注入、ASP.NET Core、EF Core、IIS設定と、Blazorコンポーネントの構造を、無関係な言語スキャナーなしで検証できる。

## クイックスタート

1. `ShunsukeF.xray-dotnet-pack` をVS Codeへ導入し、MCPサーバーを承認する。
2. C#またはBlazorプロジェクトを開く。
3. AI agentへマップ作成、対象スライスの検査、許可された修復、再スキャンを依頼する。

```text
.NETの変更影響を調べ、対象のC#とBlazorを検査する。
決定論的な修復だけを適用し、焦点を絞った検査を再実行して残留リスクを返す。
```

## 収録拡張

| 拡張 | 入力 | AI agentの主用途 |
| --- | --- | --- |
| [CSHARP-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.csharp-xray-analyzer) | `.cs`, `.csproj`, `web.config` | C#、ASP.NET Core、EF Core、IIS、DI診断 |
| [BLAZOR-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.blazor-xray) | `.razor`, `.razor.cs`, `.razor.css`, `Program.cs` | 構造、影響分析、検査、修復、ひな形生成 |

## 言語別Packを分離する理由

Java、Python、Rustはツールチェーンと利用者の作業が異なるため、単独拡張として導入する。全X-RAY系列が必要な場合だけ[AI-IN-THE-LOOP Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)を使う。

- [English README](README.md)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

Apache License 2.0。
