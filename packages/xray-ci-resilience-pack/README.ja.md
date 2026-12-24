[![VS Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.xray-ci-resilience-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-ci-resilience-pack)
[![Installs](https://vsmarketplacebadges.dev/installs/ShunsukeF.xray-ci-resilience-pack.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.xray-ci-resilience-pack)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# X-RAY CI and Resilience Pack

**CIワークフローを検査し、決定論的なローカルデータと障害で復旧処理を確認するAI agent向け。**

PIPE-X-RAY、MOCK-X-RAY、ChaosForgeを1回で導入する。AI agentはGitHub Actionsの依存関係を検査し、境界fixtureを作成・監査し、ローカルHTTP、ストリーム、プロトコル、状態、資源境界へ再現可能な障害を加えられる。

## クイックスタート

1. `ShunsukeF.xray-ci-resilience-pack` をVS Codeへ導入し、MCPサーバーを承認する。
2. ワークフローを開くか、対象となるローカルAPI境界を指定する。
3. AI agentへ依存関係の検査、境界fixtureの作成、決定論的な障害注入、再検証を依頼する。

```text
GitHub Actionsを検査し、影響ジョブを追跡する。
境界fixtureを作り、決定論的なタイムアウトを注入し、復旧証跡を返す。
```

## 収録拡張

| 拡張 | 入力 | AI agentの主用途 |
| --- | --- | --- |
| [PIPE-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.pipe-xray) | GitHub Actions YAML | ワークフロー検査、ルール説明、差分、依存追跡 |
| [MOCK-X-RAY](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray) | スキーマ、fixture | 境界データ、バイアス監査、修復、ローカルmock server |
| [ChaosForge](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | ローカルHTTP(S)、stream、state、protocol、resource境界 | 再現可能な障害注入とイベント追跡 |

- [English README](README.md)
- [Complete Pack](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)
- [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

Apache License 2.0。
