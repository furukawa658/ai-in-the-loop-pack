[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-web-api-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-web-api-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-web-api-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-web-api-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# X-RAY Web and API Testing Pack

**TypeScript project、accessibility、API契約、ブラウザーテスト、モックデータ、UI状態を検証するAI agent向け。**

関連する7つのX-RAY拡張を1回で導入する。TypeScriptの影響範囲を確認し、accessibilityと契約を検査し、境界値のテストデータを作る。モックまたはUIを確認し、Playwrightテストを診断し、限定修復後に再検査する循環を構成する。

## クイックスタート

1. `ShunsukeF.xray-web-api-pack` をVS Codeへ導入し、MCPサーバーを承認する。
2. API契約、スキーマ、fixture、Playwrightテスト、UI対象を開く。
3. AI agentへ対象に合うX-RAYツールで変更を検証するよう依頼する。

```text
TypeScriptの影響範囲を確認し、accessibility、OpenAPI、Zodを検査する。
境界fixtureを生成し、PlaywrightテストとUIを確認して、失敗を証跡付きで返す。
```

## 収録拡張

| 拡張 | 入力 | AI agentの主用途 |
| --- | --- | --- |
| [TYPESCRIPT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.typescript-xray) | `.ts`、`.tsx`、`.mts`、`.cts` | project map、symbol impact、検査、限定修復、report diff |
| [A11Y-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.a11y-xray) | HTML、local browser page | axe-core static/CDP scan、確定的修復、report diff |
| [OPENAPI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.openapi-xray) | OpenAPI 3.1 YAML / JSON | 検査、修復、契約差分、実行確認、文脈抽出 |
| [ZOD-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.zod-xray) | TypeScript Zodスキーマ | 検査、修復、プレビュー、Fuzz、LLM JSON Schema |
| [PLAYWRIGHT-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.playwright-xray) | `*.spec.*`, `*.test.*` | テスト検査、修復、ミューテーションガード |
| [MOCK-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | OpenAPI、Zod、DTO、fixture | 境界データ、バイアス検査、修復、モックサーバー |
| [UI-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ui-xray) | Windows UIA、CDP browser UI | 検査と操作証跡 |

- [English README](README.md)
- [Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

Apache License 2.0。
