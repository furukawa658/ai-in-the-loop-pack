#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type { MockProfile } from './types.js';
import { MockXrayAdapter, type MockSnapshotState } from './adapter.js';
import { generateFixtureMatrix } from './generator/matrix.js';
import { exportFixturesToSqlite } from './generator/sqliteOut.js';
import { scanFixtureDirectory, scanFixtureFile } from './scanner.js';
import {
  serializeTraceJsonl,
  startEdgeMockServer,
  type RunningMockServer,
} from './server/mockServer.js';

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(token);
    }
  }

  const command = flags.mcp ? 'mcp' : (positional[0] ?? 'help');
  return { command, positional: flags.mcp ? positional : positional.slice(1), flags };
}

function splitPaths(raw: string | boolean | undefined): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

// ============================================================================
// CLI 実行ハンドラ
// ============================================================================
async function runCli(argv: string[]): Promise<void> {
  const args = parseCliArgs(argv);

  if (args.command === 'mcp') {
    await runMcpStdioServer();
    return;
  }

  const schemaPaths = splitPaths(args.flags.schema);
  const profile = (typeof args.flags.profile === 'string' ? args.flags.profile : 'all') as MockProfile;
  const adapter = new MockXrayAdapter({ schemaPaths, defaultProfile: profile });

  switch (args.command) {
    case 'generate': {
      if (schemaPaths.length === 0) {
        console.error('Error: --schema <path1,path2> is required.');
        process.exit(1);
      }
      const ir = adapter.loadUnifiedSchema();
      const matrix = generateFixtureMatrix(ir, { profile });
      const outDir = typeof args.flags.out === 'string' ? args.flags.out : './mock-xray-out';
      fs.mkdirSync(outDir, { recursive: true });

      const rawMode = Boolean(args.flags['raw-array']);
      let totalRecords = 0;

      for (const [modelName, records] of Object.entries(matrix)) {
        totalRecords += records.length;
        const outFile = path.join(outDir, `${modelName}.fixtures.json`);
        const content = rawMode ? records.map((r) => r.payload) : records;
        fs.writeFileSync(outFile, JSON.stringify(content, null, 2) + '\n', 'utf-8');
      }

      let sqliteInfo = null;
      if (typeof args.flags.sqlite === 'string') {
        sqliteInfo = exportFixturesToSqlite(args.flags.sqlite, ir, matrix);
      }

      console.log(
        JSON.stringify(
          {
            status: 'generated',
            models: ir.models.map((m) => m.name),
            totalRecords,
            outDir,
            sqlite: sqliteInfo,
          },
          null,
          2
        )
      );
      break;
    }

    case 'scan': {
      const target = args.positional[0] ?? '.';
      const ir = adapter.loadUnifiedSchema();
      const modelMap = new Map(ir.models.map((m) => [m.name, m]));

      const summaries = fs.statSync(target).isDirectory()
        ? scanFixtureDirectory(target, modelMap)
        : [scanFixtureFile(target, ir.models[0])];

      console.log(JSON.stringify({ target, files: summaries }, null, 2));

      const hasWarning = summaries.some((s) => s.diagnostics.length > 0);
      if (args.flags['fail-on-warning'] && hasWarning) {
        process.exit(1);
      }
      break;
    }

    case 'heal': {
      const target = args.positional[0];
      if (!target) {
        console.error('Error: target fixture JSON path is required.');
        process.exit(1);
      }
      const dryRun = Boolean(args.flags['dry-run']);
      const result = adapter.applyAutoFixes(target, { profile, dryRun });
      console.log(JSON.stringify(result, null, 2));
      break;
    }

    case 'diff': {
      const snapshotPath =
        typeof args.flags.snapshot === 'string' ? args.flags.snapshot : '.mock-xray-snapshot.json';
      const current = adapter.createSnapshot();

      if (!fs.existsSync(snapshotPath) || args.flags['update-snapshot']) {
        fs.writeFileSync(snapshotPath, JSON.stringify(current, null, 2) + '\n', 'utf-8');
        console.log(JSON.stringify({ status: 'snapshot_saved', snapshotPath, schemaHash: current.schemaHash }, null, 2));
        break;
      }

      const previous = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8')) as MockSnapshotState;
      const diffs = adapter.diff(previous, current);
      console.log(JSON.stringify({ snapshotPath, diffCount: diffs.length, diffs }, null, 2));

      const hasRegression = diffs.some((d) => d.kind === 'removed_case');
      if (args.flags['fail-on-regressed'] && hasRegression) {
        process.exit(1);
      }
      break;
    }

    case 'serve': {
      if (schemaPaths.length === 0) {
        console.error('Error: --schema <path1,path2> is required.');
        process.exit(1);
      }
      const port = typeof args.flags.port === 'string' ? Number(args.flags.port) : 4010;
      const latency = typeof args.flags.latency === 'string' ? Number(args.flags.latency) : 0;
      const flaky = typeof args.flags.flaky === 'string' ? Number(args.flags.flaky) : 0;

      const ir = adapter.loadUnifiedSchema();
      const running = await startEdgeMockServer(ir, {
        port,
        defaultProfile: profile,
        defaultLatencyMs: latency,
        defaultFlakyRate: flaky,
        openApiSpec: loadFirstOpenApiSpec(schemaPaths),
      });

      console.log(`Mock-X-RAY server listening on ${running.url}`);
      console.log(`Models: ${ir.models.map((m) => m.name).join(', ')}`);
      console.log(`Headers: X-Mock-Profile (happy|boundary|evil|null-storm|all), X-Mock-Latency (ms), X-Mock-Flaky (0.0-1.0)`);

      const shutdown = async () => {
        await running.close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      break;
    }

    default: {
      console.log(`Mock-X-RAY v0.1.0 - Deterministic Edge-Case Fixture & Chaos Mock Generator
Usage:
  mock-xray generate --schema <paths> [--out <dir>] [--sqlite <dbPath>] [--profile all|boundary|evil|null-storm]
  mock-xray scan <fixtureDirOrFile> [--schema <paths>] [--fail-on-warning]
  mock-xray heal <fixtureFile.json> --schema <paths> [--dry-run]
  mock-xray diff --schema <paths> [--snapshot <file>] [--update-snapshot] [--fail-on-regressed]
  mock-xray serve --schema <paths> [--port 4010] [--profile all] [--latency 0] [--flaky 0.0]
  mock-xray --mcp`);
      break;
    }
  }
}

// ============================================================================
// stdio MCP サーバー実装 (JSON-RPC 2.0)
// ============================================================================
async function runMcpStdioServer(): Promise<void> {
  let activeMockServer: RunningMockServer | null = null;

  const tools = [
    {
      name: 'generate_edge_fixtures',
      description:
        'Generate deterministic boundary, surrogate-pair, CP932, timezone, and null-storm JSON fixtures and optional SQLite database from C# DTO, OpenAPI, or Zod schemas.',
      inputSchema: {
        type: 'object',
        properties: {
          schemaPaths: { type: 'array', items: { type: 'string' }, description: 'Paths to .cs, .ts (Zod), or OpenAPI .json files/directories' },
          outDir: { type: 'string', description: 'Output directory for JSON fixtures' },
          sqlitePath: { type: 'string', description: 'Optional output .sqlite database path' },
          profile: { type: 'string', enum: ['happy', 'boundary', 'evil', 'null-storm', 'all'] },
          rawArray: { type: 'boolean', description: 'Output raw payload objects instead of metadata wrappers' },
        },
        required: ['schemaPaths'],
      },
    },
    {
      name: 'audit_test_data',
      description:
        'Audit existing test fixtures or mock JSON files for happy-path bias (missing nulls, zero/negative numbers, surrogate pairs, CP932 characters, or timezone rollovers).',
      inputSchema: {
        type: 'object',
        properties: {
          targetPath: { type: 'string', description: 'Fixture JSON file or directory path' },
          schemaPaths: { type: 'array', items: { type: 'string' } },
        },
        required: ['targetPath'],
      },
    },
    {
      name: 'heal_test_fixtures',
      description:
        'Non-destructively append deterministic schema-derived edge cases into an existing happy-path-only fixture JSON file.',
      inputSchema: {
        type: 'object',
        properties: {
          fixturePath: { type: 'string' },
          schemaPaths: { type: 'array', items: { type: 'string' } },
          profile: { type: 'string', enum: ['boundary', 'evil', 'null-storm', 'all'] },
        },
        required: ['fixturePath', 'schemaPaths'],
      },
    },
    {
      name: 'start_edge_mock_server',
      description:
        'Start a local deterministic chaos mock HTTP server supporting X-Mock-Profile, X-Mock-Latency, and X-Mock-Flaky headers.',
      inputSchema: {
        type: 'object',
        properties: {
          schemaPaths: { type: 'array', items: { type: 'string' } },
          port: { type: 'number', default: 4010 },
          defaultProfile: { type: 'string', enum: ['happy', 'boundary', 'evil', 'null-storm', 'all'] },
          defaultLatencyMs: { type: 'number', default: 0 },
          defaultFlakyRate: { type: 'number', default: 0 },
        },
        required: ['schemaPaths'],
      },
    },
    {
      name: 'get_edge_mock_trace',
      description: 'Export metadata-only HTTP traces from the active mock server, including body hashes and OpenAPI contract violations.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'export_edge_mock_trace',
      description: 'Export the active metadata-only HTTP trace to a JSONL file. One retained entry is written per line; request and response bodies are never included.',
      inputSchema: {
        type: 'object',
        properties: {
          outputPath: { type: 'string', description: 'Destination .jsonl file path.' },
        },
        required: ['outputPath'],
      },
    },
    {
      name: 'replay_edge_mock_trace',
      description: 'Replay GET requests from retained trace metadata and compare HTTP status, MOCK-X-RAY headers, and response body hashes. Request bodies are never retained.',
      inputSchema: {
        type: 'object',
        properties: {
          entries: { type: 'array', items: { type: 'object' }, description: 'Optional trace entries; the active server trace is used when omitted.' },
        },
      },
    },
    {
      name: 'clear_edge_mock_trace',
      description: 'Clear retained metadata-only traces from the active mock server.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'stop_edge_mock_server',
      description: 'Stop the currently running Mock-X-RAY HTTP mock server.',
      inputSchema: { type: 'object', properties: {} },
    },
  ];

  const rl = readline.createInterface({ input: process.stdin, terminal: false });

  const sendRpc = (id: unknown, result: unknown) => {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  };

  const sendRpcError = (id: unknown, code: number, message: string) => {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
  };

  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: { id?: unknown; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }

    if (msg.id === undefined) continue;

    if (msg.method === 'initialize') {
      sendRpc(msg.id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-xray-mcp', version: '0.1.0' },
      });
      continue;
    }

    if (msg.method === 'tools/list') {
      sendRpc(msg.id, { tools });
      continue;
    }

    if (msg.method === 'tools/call') {
      const toolName = String(msg.params?.name ?? '');
      const toolArgs = (msg.params?.arguments as Record<string, unknown>) ?? {};

      try {
        if (toolName === 'generate_edge_fixtures') {
          const schemaPaths = (toolArgs.schemaPaths as string[]) ?? [];
          const profile = (toolArgs.profile as MockProfile) ?? 'all';
          const adapter = new MockXrayAdapter({ schemaPaths, defaultProfile: profile });
          const ir = adapter.loadUnifiedSchema();
          const matrix = generateFixtureMatrix(ir, { profile });

          const outDir = typeof toolArgs.outDir === 'string' ? toolArgs.outDir : undefined;
          if (outDir) {
            fs.mkdirSync(outDir, { recursive: true });
            for (const [modelName, records] of Object.entries(matrix)) {
              const data = toolArgs.rawArray ? records.map((r) => r.payload) : records;
              fs.writeFileSync(
                path.join(outDir, `${modelName}.fixtures.json`),
                JSON.stringify(data, null, 2) + '\n',
                'utf-8'
              );
            }
          }

          const sqliteRes =
            typeof toolArgs.sqlitePath === 'string'
              ? exportFixturesToSqlite(toolArgs.sqlitePath, ir, matrix)
              : null;

          sendRpc(msg.id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    models: ir.models.map((m) => m.name),
                    caseCounts: Object.fromEntries(
                      Object.entries(matrix).map(([k, v]) => [k, v.length])
                    ),
                    outDir: outDir ?? null,
                    sqlite: sqliteRes,
                    sampleEvilCases: Object.fromEntries(
                      Object.entries(matrix).map(([k, v]) => [
                        k,
                        v.filter((r) => r.profile !== 'happy').slice(0, 5),
                      ])
                    ),
                  },
                  null,
                  2
                ),
              },
            ],
          });
          continue;
        }

        if (toolName === 'audit_test_data') {
          const targetPath = String(toolArgs.targetPath ?? '');
          const schemaPaths = (toolArgs.schemaPaths as string[]) ?? [];
          const adapter = new MockXrayAdapter({ schemaPaths });
          const ir = adapter.loadUnifiedSchema();
          const modelMap = new Map(ir.models.map((m) => [m.name, m]));

          const summaries = fs.statSync(targetPath).isDirectory()
            ? scanFixtureDirectory(targetPath, modelMap)
            : [scanFixtureFile(targetPath, ir.models[0])];

          sendRpc(msg.id, {
            content: [{ type: 'text', text: JSON.stringify({ summaries }, null, 2) }],
          });
          continue;
        }

        if (toolName === 'heal_test_fixtures') {
          const fixturePath = String(toolArgs.fixturePath ?? '');
          const schemaPaths = (toolArgs.schemaPaths as string[]) ?? [];
          const profile = (toolArgs.profile as MockProfile) ?? 'all';
          const adapter = new MockXrayAdapter({ schemaPaths, defaultProfile: profile });
          const res = adapter.applyAutoFixes(fixturePath, { profile });

          sendRpc(msg.id, {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          });
          continue;
        }

        if (toolName === 'start_edge_mock_server') {
          if (activeMockServer) {
            await activeMockServer.close();
            activeMockServer = null;
          }
          const schemaPaths = (toolArgs.schemaPaths as string[]) ?? [];
          const adapter = new MockXrayAdapter({ schemaPaths });
          const ir = adapter.loadUnifiedSchema();
          activeMockServer = await startEdgeMockServer(ir, {
            port: typeof toolArgs.port === 'number' ? toolArgs.port : 4010,
            defaultProfile: (toolArgs.defaultProfile as MockProfile) ?? 'all',
            defaultLatencyMs: typeof toolArgs.defaultLatencyMs === 'number' ? toolArgs.defaultLatencyMs : 0,
            defaultFlakyRate: typeof toolArgs.defaultFlakyRate === 'number' ? toolArgs.defaultFlakyRate : 0,
            openApiSpec: loadFirstOpenApiSpec(schemaPaths),
          });

          sendRpc(msg.id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    status: 'running',
                    url: activeMockServer.url,
                    endpoints: ir.models.map((m) => `${activeMockServer!.url}/api/${m.name.toLowerCase()}s`),
                  },
                  null,
                  2
                ),
              },
            ],
          });
          continue;
        }

        if (toolName === 'get_edge_mock_trace') {
          sendRpc(msg.id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { status: activeMockServer ? 'running' : 'not_running', entries: activeMockServer?.getTrace() ?? [] },
                  null,
                  2
                ),
              },
            ],
          });
          continue;
        }

        if (toolName === 'export_edge_mock_trace') {
          if (!activeMockServer) {
            sendRpc(msg.id, {
              content: [{ type: 'text', text: JSON.stringify({ status: 'not_running', entryCount: 0 }) }],
            });
          } else {
            const outputPath = path.resolve(String(toolArgs.outputPath ?? ''));
            if (!outputPath || !String(toolArgs.outputPath ?? '').trim()) {
              throw new Error('outputPath is required');
            }
            const entries = activeMockServer.getTrace();
            fs.mkdirSync(path.dirname(outputPath), { recursive: true });
            fs.writeFileSync(outputPath, serializeTraceJsonl(entries), 'utf-8');
            sendRpc(msg.id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    { status: 'exported', outputPath, entryCount: entries.length, format: 'jsonl', metadataOnly: true },
                    null,
                    2
                  ),
                },
              ],
            });
          }
          continue;
        }

        if (toolName === 'replay_edge_mock_trace') {
          if (!activeMockServer) {
            sendRpc(msg.id, {
              content: [{ type: 'text', text: JSON.stringify({ status: 'not_running', results: [] }) }],
            });
          } else {
            const entries = Array.isArray(toolArgs.entries)
              ? (toolArgs.entries as Parameters<RunningMockServer['replayTrace']>[0])
              : undefined;
            const results = await activeMockServer.replayTrace(entries);
            sendRpc(msg.id, {
              content: [{ type: 'text', text: JSON.stringify({ status: 'replayed', results }, null, 2) }],
            });
          }
          continue;
        }

        if (toolName === 'clear_edge_mock_trace') {
          activeMockServer?.clearTrace();
          sendRpc(msg.id, {
            content: [{ type: 'text', text: JSON.stringify({ status: activeMockServer ? 'cleared' : 'not_running' }) }],
          });
          continue;
        }

        if (toolName === 'stop_edge_mock_server') {
          if (activeMockServer) {
            const stats = activeMockServer.getStats();
            await activeMockServer.close();
            activeMockServer = null;
            sendRpc(msg.id, {
              content: [{ type: 'text', text: JSON.stringify({ status: 'stopped', stats }, null, 2) }],
            });
          } else {
            sendRpc(msg.id, {
              content: [{ type: 'text', text: JSON.stringify({ status: 'not_running' }) }],
            });
          }
          continue;
        }

        sendRpcError(msg.id, -32601, `Unknown tool: ${toolName}`);
      } catch (err) {
        sendRpcError(msg.id, -32000, err instanceof Error ? err.message : String(err));
      }
      continue;
    }

    sendRpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

function loadFirstOpenApiSpec(schemaPaths: string[]): Record<string, unknown> | undefined {
  const files = schemaPaths.flatMap(collectJsonFiles);
  for (const filePath of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
      if (parsed.openapi || parsed.swagger || parsed.paths) return parsed;
    } catch {
      continue;
    }
  }
  return undefined;
}

function collectJsonFiles(targetPath: string): string[] {
  if (!fs.existsSync(targetPath)) return [];
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return targetPath.toLowerCase().endsWith('.json') ? [targetPath] : [];
  if (!stat.isDirectory()) return [];

  const files: string[] = [];
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (entry.isDirectory() && (entry.name === 'node_modules' || entry.name.startsWith('.'))) continue;
    const childPath = path.join(targetPath, entry.name);
    files.push(...(entry.isDirectory() ? collectJsonFiles(childPath) : entry.name.toLowerCase().endsWith('.json') ? [childPath] : []));
  }
  return files;
}

runCli(process.argv.slice(2)).catch((err) => {
  console.error(err);
  process.exit(1);
});
