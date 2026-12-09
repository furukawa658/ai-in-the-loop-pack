[![Marketplace](https://vsmarketplacebadges.dev/version/ShunsukeF.chaos-forge.svg)](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](https://github.com/furukawa658/ai-in-the-loop-pack/blob/main/LICENSE)

# ChaosForge

**ローカルAPIに再現可能な障害を発生させるAIエージェント向けツールである。**

ChaosForgeは、VS Code、CLI、MCPから使えるZero-LLMの決定論的カオスプロキシ兼モックサーバーである。乱数を使わず、HTTP status、時間軸、TCP、stream、認証、状態遷移、header、CORS、resource境界の障害を再現する。

[AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack)の一部である。

[English README](README.md) | [Marketplace](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) | [ソースとIssue](https://github.com/furukawa658/ai-in-the-loop-pack)

## エージェント向けクイックスタート

1. `ShunsukeF.chaos-forge`をインストールし、ローカルMCP serverの利用を承認する。
2. エージェントから`start_chaos_proxy`を呼び、loopbackの`targetUrl`またはstandalone mockを起動する。
3. client testを実行し、`get_chaos_events`で障害と連番を確認する。同じreplay commandで再実行し、修正後も同じ条件を使う。

```powershell
code --install-extension ShunsukeF.chaos-forge
```

指示例:

> ChaosForgeをport 4020のrace-and-flaky profileで起動し、対象E2E testを実行する。eventを確認してclient codeを修正し、同じrequest sequenceで再検証する。

## 主な機能

- localhost APIの手前で使えるHTTP(S) reverse proxy mode。
- routeとresponse bodyを明示するstandalone mock mode。
- status、timing、TCP、stream、auth、state、header、CORS、resource境界を扱う`CHAOS-001`〜`CHAOS-024`。
- `always`、rate、bitmask、every-N、burstの決定論的trigger。
- `X-Chaos-Rule`、`X-Chaos-Fail-Pattern`、`X-Chaos-Latency`、`X-Chaos-Cut-At`。
- CLI、MCP、VS Code status bar、profile切替、event stream、replay curl copy。
- runtimeのLLM呼出しとrandom障害選択なし。

## 決定論的ルール一覧

| Rule | カテゴリ | 動作 |
| --- | --- | --- |
| `CHAOS-001` | Status Storm | `503`、`429`、`502`、`504`を周期・maskで返す |
| `CHAOS-002` | Retry-After Traps | 秒数、HTTP-date、`0`、負数を返す |
| `CHAOS-003` | Redirect Loop | `301`、`302`、`307`、`308`を返す |
| `CHAOS-004` | False 200 | `200 OK`のまま空body、HTML、error JSONを返す |
| `CHAOS-005` | Status Edges | `204`、`202`、`408`、`409`、`413`、`422`を返す |
| `CHAOS-006` | Out-of-Order Race | 奇数requestを遅延し偶数requestを先に返す |
| `CHAOS-007` | Latency Waveform | 固定値またはsawtooth波形で遅延する |
| `CHAOS-008` | TTFB Stall | status line送信前に停止する |
| `CHAOS-009` | Slow Drip | 指定byte数ごとに固定間隔で送信する |
| `CHAOS-010` | Clock Skew | `Date` headerをずらす |
| `CHAOS-011` | Half-Close | 指定割合でresponse socketを切断する |
| `CHAOS-012` | Upload Reset | request受信中に接続をresetする |
| `CHAOS-013` | Chunked Glitch | 終端chunkを送らず切断する |
| `CHAOS-014` | SSE Drop/Replay | SSE eventを重複し切断する |
| `CHAOS-015` | Auth Refresh Storm | 固定本数へ連続`401`を返した後に成功する |
| `CHAOS-016` | Duplicate Arrival | 同一idempotency keyへ`409`を返す |
| `CHAOS-017` | Stale Read | 期限内の更新前snapshotを返す |
| `CHAOS-018` | Cursor Drift | paginationの項目を重複・欠落させる |
| `CHAOS-019` | Content-Type Lie | encodingまたはmedia typeを偽装する |
| `CHAOS-020` | Compression Mismatch | 非圧縮bodyへgzip宣言を付ける |
| `CHAOS-021` | CORS Failure | preflight拒否またはallow-origin削除を行う |
| `CHAOS-022` | Cache/Cookie Poison | immutable cacheと上限付き巨大cookieを返す |
| `CHAOS-023` | Payload Bloat | 上限付きでpayloadを増幅する |
| `CHAOS-024` | Nested JSON Bomb | 設定上限までJSONを深く入れ子にする |

## CLI

```bash
chaos-forge proxy --target http://127.0.0.1:5000 --port 4020 --profile race-and-flaky
chaos-forge serve --config ./chaos-forge.json --port 4020 --profile passthrough
chaos-forge replay --trace ./.chaos-trace.jsonl --request-id cf_0004
chaos-forge --mcp
```

```json
{
  "port": 4020,
  "targetUrl": "http://127.0.0.1:5000",
  "traceFile": ".chaos-trace.jsonl",
  "maxPayloadRepetitions": 1000,
  "maxNestedJsonDepth": 1000,
  "maxRequestBodyBytes": 10000000,
  "upstreamTimeoutMs": 30000,
  "rules": [
    {
      "id": "search-race",
      "rule": "CHAOS-006",
      "enabled": true,
      "method": "GET",
      "pathPattern": "/api/search*",
      "trigger": { "type": "always" },
      "params": { "slowMs": 1500, "fastMs": 10 }
    }
  ]
}
```

## MCP tool

- `start_chaos_proxy`: proxyまたはmock serverを起動する。
- `set_chaos_rule`: 実行中serverのruleを追加・置換する。
- `get_chaos_events`: request、rule、status、latency、replay commandを返す。
- `stop_chaos_proxy`: serverを停止する。

## VS Code extension

- status barから起動・profile切替を行う。
- Chaos Event Streamでrequestと障害eventを表示する。
- Replay CommandとMCP設定をclipboardへ出力する。
- `chaos-forge.local` MCP serverを自動登録する。

| 設定 | 既定値 | 内容 |
| --- | --- | --- |
| `chaosForge.port` | `4020` | loopback port |
| `chaosForge.targetUrl` | `""` | loopback HTTP(S) proxy先。空欄はmock mode |
| `chaosForge.defaultProfile` | `"race-and-flaky"` | 起動時profile |
| `chaosForge.configPath` | `"chaos-forge.json"` | workspace相対設定path |

## Safetyと制限

- listenerはloopbackだけへbindする。
- proxy targetはcredentialなしのloopback HTTP(S)に限定する。
- traceにはrequest bodyとresponse bodyを含めない。
- payload増幅の既定上限は`1000`、最大上限は`10000`である。nestingの既定上限は`1000`、最大上限は`2000`である。
- request bodyは既定で`10 MB`、upstream timeoutは既定で`30秒`に制限する。
- configとtrace pathは、利用者が明示設定または選択した場合だけ読む。
- socket・HTTP stream faultは管理下のlocal test専用である。production endpointをproxy targetとして受け付けない。

## 開発

```powershell
npm install
npm run check --workspace chaos-forge
npm test --workspace chaos-forge
npm run package --workspace chaos-forge
```

## License

Apache License 2.0.
