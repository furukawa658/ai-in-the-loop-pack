![mock-xray feature overview](https://raw.githubusercontent.com/furukawa658/ai-in-the-loop-pack/main/packages/mock-xray/media/mock-xray.jpg)

# MOCK-X-RAY

[![Zero-LLM Deterministic](https://img.shields.io/badge/Zero--LLM-Deterministic-10b981?style=flat-square)](https://github.com/furukawa658/ai-in-the-loop-pack)
[![MCP Ready](https://img.shields.io/badge/MCP-Ready-00d2ff?style=flat-square)](https://github.com/furukawa658/ai-in-the-loop-pack)

日本語: [README.ja.md](README.ja.md)

**Stop AI-generated happy-path test data.**
Deterministically generate boundary, surrogate-pair, CP932 legacy character, timezone rollover, and null-storm **JSON / SQLite fixtures** and a **local contract-aware fixture server** directly from **OpenAPI 3.x**, **Zod**, and **C# DTOs**, with zero LLM calls and zero randomness.

Part of the [AI-IN-THE-LOOP PACK](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.ai-in-the-loop-pack).

## Why MOCK-X-RAY?

AI coding agents asked for mock APIs or fixtures almost always return clean happy-path data (`"John Doe"`, `"山田太郎"`, `100`, `"2026-01-01T00:00:00Z"`). Production bugs hide in the edges they skip:

- **Off-by-one and overflow**: `0`, `-1`, `maxLength + 1`, `Int32.MaxValue`, IEEE 754 `0.1 + 0.2`.
- **Surrogate pairs and ZWJ emojis**: `"𠮷野家"`, `"𩸽"`, `"👨‍👩‍👧‍👦"` break UTF-16 `.Length` versus UTF-8 byte truncation.
- **Japanese legacy CP932 and wave dash**: `"㈱"`, `"髙"`, `"﨑"`, `"①"`, `"〜"` (`U+301C`) versus `"～"` (`U+FF5E`).
- **Timezone rollovers**: JST `+09:00` midnight crossing into the previous UTC day, leap years (`02-29`), `DateTime.MinValue`.
- **Null storms and omitted keys**: explicit `null` versus missing optional or required keys (Zod `.optional()` versus `.nullable()`, C# `NullReferenceException`).

MOCK-X-RAY parses your schemas statically and expands a deterministic, diff-friendly test vector matrix in milliseconds.

## Key capabilities

1. **Unified parser for OpenAPI, C# DTO, and Zod.** Extracts `[Required]`, `[StringLength]`, `[Range]`, `decimal(18,2)`, nullable reference types, OpenAPI 3.1 `allOf` / `$ref`, and Zod `.min().max().int().nullish()` constraints without heavy runtimes.
2. **Deterministic edge vector matrix (`MOCK-001` to `MOCK-010`).** Reproducible `happy`, `boundary`, `evil`, and `null-storm` profiles with no random seed.
3. **`node:sqlite` real-table export.** Creates `.sqlite` databases with `NOT NULL` enforced, records DB-rejected rows in `_mock_xray_cases`, and seeds valid edge rows for EF Core and integration tests.
4. **Happy-path bias scanner and self-healer (`scan` / `heal`).** Audits `*.fixtures.json` with `MOCK-AUDIT-001` to `008`, computes an **edge coverage score (0 to 100)**, and non-destructively appends missing edge cases.
5. **Deterministic contract-aware fixture server (`serve`).** Per-request selectors:
   - `X-Mock-Profile: happy | boundary | evil | null-storm | all`
   - `X-Mock-Case: surrogate_pair_kanji`
   - `?__mode=single`, `?__case=<id>`, and `?__validate=strict` (returns `422` on constraint violations)
   - Use [ChaosForge](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.chaos-forge) in front of this server for deterministic latency and fault injection.
6. **Metadata-only contract traces and replay.** Retains request method, path, status, MOCK-X-RAY selectors, body hashes, and OpenAPI response violations, then replays GET traces to compare status and body hash. Request and response bodies are not retained; POST payload replay is intentionally unavailable.

## VS Code extension

- Diagnostics for `*.fixtures.json` files on open and save (`MOCK-AUDIT-001` to `008`), driven by the schemas listed in `mockXray.schemaPaths`.
- Commands: **MOCK-X-RAY: Scan Active Fixture**, **Heal Active Fixture**, **Copy MCP Server Configuration**.
- The MCP server registers automatically for GitHub Copilot Chat.

| Setting | Default | Description |
| :--- | :--- | :--- |
| `mockXray.schemaPaths` | `[]` | OpenAPI JSON, Zod TypeScript, or C# DTO files and directories. Relative paths resolve from the workspace root. |
| `mockXray.autoScanOnSave` | `true` | Scan fixtures when opened or saved. |

## Edge-case rule matrix

| Rule ID | Target type | Deterministic vectors | Bugs caught |
| :--- | :--- | :--- | :--- |
| **MOCK-001** | `int`, `long` | `0`, `-1`, `min - 1`, `min`, `max`, `max + 1`, `2147483647`, `9007199254740991` | Off-by-one `<` versus `<=`, Int32 overflow, JS precision loss |
| **MOCK-002** | `decimal`, `number` | `0.00`, `0.0001`, `0.1 + 0.2`, `-0.01`, `9999999999.99` | Tax rounding drift, SQLite `REAL` versus C# `decimal` |
| **MOCK-003** | `string` (length) | `""`, `"   "`, `maxLength`, `maxLength + 1` | Missing `IsNullOrWhiteSpace`, DB column truncation |
| **MOCK-004** | `string` (Unicode) | `"𠮷野家 𩸽定食 𠮟る"`, `"👨‍👩‍👧‍👦👍🏽🇯🇵"` | UTF-16 surrogate pair slicing corruption |
| **MOCK-005** | `string` (JP legacy) | `"㈱テスト髙橋﨑山①㍉㍑"`, `"10:00〜18:00 / 10:00～18:00"` | Shift-JIS / CP932 mojibake, CSV export corruption |
| **MOCK-006** | `string` (control) | `"\r\n"`, `"\t"`, `"\u0000"`, XSS and SQL probes | CSV/TSV delimiter break, PostgreSQL NULL-byte rejection |
| **MOCK-007** | `DateTime`, ISO | `2026-03-01T00:30:00+09:00`, `2024-02-29`, `0001-01-01T00:00:00Z` | UTC/JST date rollover mismatch, `DateTime.MinValue` |
| **MOCK-008** | `nullable`, `optional` | explicit `null`, omitted optional key, omitted required key, `null-storm` | C# `NullReferenceException`, Zod `.optional()` versus `.nullable()` |
| **MOCK-009** | `Array`, `List<T>` | `[]`, one item, `maxItems + 1` items, `[item, null, item]` | `.First()` exceptions, pagination off-by-one |
| **MOCK-010** | `Enum`, `Guid` | undefined enum (`99999`), `00000000-0000-0000-0000-000000000000`, uppercase UUID | Missing `Enum.IsDefined`, uninitialized `Guid.Empty` |

## CLI and MCP

The CLI is bundled as `dist/cli.cjs` (`mock-xray`). From a clone: `npm run build --workspace mock-xray`, then `node packages/mock-xray/dist/cli.cjs <command>`.

```bash
# Generate deterministic JSON fixtures and a SQLite database
mock-xray generate --schema ./src/Dtos --out ./fixtures --sqlite ./edge.sqlite --profile all

# Audit existing fixtures for happy-path bias
mock-xray scan ./tests/fixtures --schema ./src/Dtos --fail-on-warning

# Non-destructively append missing edge cases
mock-xray heal ./tests/fixtures/OrderDto.fixtures.json --schema ./src/Dtos

# Compare against a snapshot
mock-xray diff --schema ./src/Dtos --snapshot ./.mock-xray-snapshot.json --fail-on-regressed

# Start the fixture server for Playwright or frontend E2E
mock-xray serve --schema ./src/Dtos --port 4010 --profile boundary
# Add deterministic failures by placing ChaosForge in front of this server

# Export and replay metadata-only traces
curl http://127.0.0.1:4010/__mock__/trace
curl -X POST http://127.0.0.1:4010/__mock__/trace/replay -H "Content-Type: application/json" -d '{}'
```

OpenAPI JSON included in `--schema` is also used to report response type, required-field, enum, minimum, and maximum violations in the retained trace.

### MCP tools (`mock-xray --mcp`)

- `generate_edge_fixtures`: build JSON and SQLite edge-case datasets from schemas.
- `audit_test_data`: score existing fixtures (0 to 100) and flag missing edge dimensions.
- `heal_test_fixtures`: append missing deterministic edge cases without overwriting records.
- `start_edge_mock_server` / `stop_edge_mock_server`: control an in-process chaos HTTP mock endpoint.
- `get_edge_mock_trace` / `clear_edge_mock_trace`: read or clear metadata-only request evidence.
- `export_edge_mock_trace`: write one metadata-only trace entry per JSONL line to an explicit path.
- `replay_edge_mock_trace`: replay retained GET traces and report status, MOCK-X-RAY header, and body-hash mismatches.

## License

Apache-2.0 © Shunsuke F

## Feedback and support

- [Rate or review this extension](https://marketplace.visualstudio.com/items?itemName=ShunsukeF.mock-xray&ssr=false#review-details)
- [Report a problem](https://github.com/furukawa658/ai-in-the-loop-pack/issues)
- [Star the repository](https://github.com/furukawa658/ai-in-the-loop-pack)
