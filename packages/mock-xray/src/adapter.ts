import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type {
  GeneratedRecord,
  MockProfile,
  UnifiedModelIR,
  UnifiedSchemaIR,
} from './types.js';
import { parseOpenApiToIR } from './parsers/openapi.js';
import { parseCSharpToIR } from './parsers/csharp.js';
import { parseZodToIR } from './parsers/zod.js';
import { generateFixtureMatrix } from './generator/matrix.js';
import { scanFixtureFile, type FixtureScanSummary } from './scanner.js';

export interface XrayDiagnostic {
  ruleId: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  filePath: string;
  line: number;
  column: number;
  fixable: boolean;
}

export interface XrayScanResult {
  filePath: string;
  diagnostics: XrayDiagnostic[];
  metadata: Record<string, unknown>;
}

export interface XrayDiffEntry {
  kind: 'added_case' | 'removed_case' | 'payload_changed' | 'coverage_regressed';
  caseId: string;
  modelName: string;
  detail: string;
}

export interface XrayHealResult {
  filePath: string;
  healed: boolean;
  addedRecords: number;
  beforeScore: number;
  afterScore: number;
  appliedRules: string[];
}

export interface MockSnapshotState {
  schemaHash: string;
  generatedAt: string;
  models: Record<
    string,
    {
      fieldCount: number;
      cases: Record<string, { ruleId: string; profile: string; payloadHash: string }>;
    }
  >;
}

export interface MockXrayAdapterOptions {
  schemaPaths?: string[];
  defaultProfile?: MockProfile;
  /** true の場合、ラッパーメタデータ付き配列ではなく純粋な payload 配列として JSON を修復する */
  rawPayloadArrayMode?: boolean;
}

export class MockXrayAdapter {
  public readonly name = 'mock-xray';
  public readonly version = '0.1.0';
  private readonly schemaPaths: string[];
  private readonly defaultProfile: MockProfile;
  private readonly rawPayloadArrayMode: boolean;

  constructor(options: MockXrayAdapterOptions = {}) {
    this.schemaPaths = options.schemaPaths ?? [];
    this.defaultProfile = options.defaultProfile ?? 'all';
    this.rawPayloadArrayMode = options.rawPayloadArrayMode ?? false;
  }

  /**
   * 複数ソース（OpenAPI / C# / Zod）から統一スキーマIRを構築する
   */
  public loadUnifiedSchema(paths: string[] = this.schemaPaths): UnifiedSchemaIR {
    const mergedModels: UnifiedModelIR[] = [];

    for (const p of paths) {
      if (!fs.existsSync(p)) continue;
      const stat = fs.statSync(p);
      if (stat.isDirectory()) {
        const subFiles = collectSchemaFiles(p);
        const subIr = this.loadUnifiedSchema(subFiles);
        mergedModels.push(...subIr.models);
        continue;
      }

      const content = fs.readFileSync(p, 'utf-8');
      if (p.endsWith('.cs')) {
        mergedModels.push(...parseCSharpToIR(content, p).models);
      } else if (p.endsWith('.ts') || p.endsWith('.mts')) {
        mergedModels.push(...parseZodToIR(content, p).models);
      } else if (p.endsWith('.json')) {
        try {
          const jsonObj = JSON.parse(content) as Record<string, unknown>;
          if (jsonObj.openapi || jsonObj.swagger || jsonObj.components) {
            mergedModels.push(...parseOpenApiToIR(jsonObj, p).models);
          }
        } catch {
          // 非OpenAPI JSONは無視
        }
      }
    }

    return { version: '1.0', models: mergedModels };
  }

  /**
   * @xray/core scan 実装: 既存フィクスチャJSONの正常系偏重を監査する
   */
  public scan(targetFilePath: string): XrayScanResult {
    const ir = this.loadUnifiedSchema();
    const model = this.findMatchingModel(targetFilePath, ir);
    const summary: FixtureScanSummary = scanFixtureFile(targetFilePath, model);

    const diagnostics: XrayDiagnostic[] = summary.diagnostics.map((d) => ({
      ruleId: d.ruleId,
      severity: d.severity,
      message: d.message,
      filePath: d.filePath,
      line: d.line,
      column: d.column,
      fixable: Boolean(model),
    }));

    return {
      filePath: targetFilePath,
      diagnostics,
      metadata: {
        recordCount: summary.recordCount,
        edgeCoverageScore: summary.edgeCoverageScore,
        matchedModel: model?.name ?? null,
        observedSignals: summary.observedSignals,
      },
    };
  }

  /**
   * @xray/core snapshot 実装: 現在のスキーマから生成される決定論的ベクタのスナップショットを作成
   */
  public createSnapshot(schemaPaths: string[] = this.schemaPaths): MockSnapshotState {
    const ir = this.loadUnifiedSchema(schemaPaths);
    const matrix = generateFixtureMatrix(ir, { profile: this.defaultProfile });
    const modelsState: MockSnapshotState['models'] = {};

    for (const model of ir.models) {
      const casesMap: Record<string, { ruleId: string; profile: string; payloadHash: string }> = {};
      for (const rec of matrix[model.name] ?? []) {
        casesMap[rec.caseId] = {
          ruleId: rec.ruleId,
          profile: rec.profile,
          payloadHash: sha256(JSON.stringify(rec.payload)),
        };
      }
      modelsState[model.name] = {
        fieldCount: model.fields.length,
        cases: casesMap,
      };
    }

    return {
      schemaHash: sha256(JSON.stringify(ir)),
      generatedAt: new Date().toISOString(),
      models: modelsState,
    };
  }

  /**
   * @xray/core diff 実装: 前回スナップショットと現在スキーマの決定論的ケース差分を算出
   */
  public diff(previous: MockSnapshotState, current: MockSnapshotState): XrayDiffEntry[] {
    const diffs: XrayDiffEntry[] = [];
    const allModels = new Set([
      ...Object.keys(previous.models),
      ...Object.keys(current.models),
    ]);

    for (const modelName of allModels) {
      const prevModel = previous.models[modelName];
      const currModel = current.models[modelName];

      if (!prevModel && currModel) {
        for (const caseId of Object.keys(currModel.cases)) {
          diffs.push({
            kind: 'added_case',
            caseId,
            modelName,
            detail: `新規モデル ${modelName} のエッジケース ${caseId} が追加されました`,
          });
        }
        continue;
      }

      if (prevModel && !currModel) {
        for (const caseId of Object.keys(prevModel.cases)) {
          diffs.push({
            kind: 'removed_case',
            caseId,
            modelName,
            detail: `モデル ${modelName} の削除に伴いケース ${caseId} が消失しました`,
          });
        }
        continue;
      }

      const prevCases = prevModel!.cases;
      const currCases = currModel!.cases;
      const allCaseIds = new Set([...Object.keys(prevCases), ...Object.keys(currCases)]);

      for (const caseId of allCaseIds) {
        if (!prevCases[caseId]) {
          diffs.push({
            kind: 'added_case',
            caseId,
            modelName,
            detail: `新規エッジケース追加: ${caseId} (${currCases[caseId]?.ruleId})`,
          });
        } else if (!currCases[caseId]) {
          diffs.push({
            kind: 'removed_case',
            caseId,
            modelName,
            detail: `既存エッジケース消失（テスト退行リスク）: ${caseId}`,
          });
        } else if (prevCases[caseId].payloadHash !== currCases[caseId].payloadHash) {
          diffs.push({
            kind: 'payload_changed',
            caseId,
            modelName,
            detail: `制約変更によりテストベクタが更新されました: ${caseId}`,
          });
        }
      }
    }

    return diffs;
  }

  /**
   * @xray/core applyAutoFixes (heal) 実装:
   * 既存の正常系偏重フィクスチャJSONに対し、スキーマ由来の決定論的エッジケースを非破壊で自動補完する
   */
  public applyAutoFixes(
    targetFilePath: string,
    options: { profile?: MockProfile; dryRun?: boolean } = {}
  ): XrayHealResult {
    const ir = this.loadUnifiedSchema();
    const model = this.findMatchingModel(targetFilePath, ir);
    const beforeScan = scanFixtureFile(targetFilePath, model);

    if (!model) {
      return {
        filePath: targetFilePath,
        healed: false,
        addedRecords: 0,
        beforeScore: beforeScan.edgeCoverageScore,
        afterScore: beforeScan.edgeCoverageScore,
        appliedRules: [],
      };
    }

    const matrix = generateFixtureMatrix(
      { version: '1.0', models: [model] },
      { profile: options.profile ?? this.defaultProfile }
    );
    const generatedRecords = matrix[model.name] ?? [];

    const existingRaw = JSON.parse(fs.readFileSync(targetFilePath, 'utf-8')) as unknown;
    const { merged, addedRecords, appliedRules } = mergeFixturesDeterministically(
      existingRaw,
      generatedRecords,
      this.rawPayloadArrayMode
    );

    const serialized = JSON.stringify(merged, null, 2) + '\n';
    if (!options.dryRun && addedRecords > 0) {
      fs.writeFileSync(targetFilePath, serialized, 'utf-8');
    }

    // 修復後のスコアを計測
    const tmpScore = options.dryRun
      ? beforeScan.edgeCoverageScore
      : scanFixtureFile(targetFilePath, model).edgeCoverageScore;

    return {
      filePath: targetFilePath,
      healed: addedRecords > 0,
      addedRecords,
      beforeScore: beforeScan.edgeCoverageScore,
      afterScore: tmpScore,
      appliedRules: Array.from(appliedRules),
    };
  }

  private findMatchingModel(filePath: string, ir: UnifiedSchemaIR): UnifiedModelIR | undefined {
    if (ir.models.length === 0) return undefined;
    const baseName = path
      .basename(filePath, '.json')
      .replace(/\.(fixtures?|mocks?|data|cases)$/i, '')
      .toLowerCase();

    return (
      ir.models.find((m) => m.name.toLowerCase() === baseName) ??
      ir.models.find((m) => baseName.includes(m.name.toLowerCase())) ??
      (ir.models.length === 1 ? ir.models[0] : undefined)
    );
  }
}

function mergeFixturesDeterministically(
  existingRaw: unknown,
  generated: GeneratedRecord[],
  rawPayloadArrayMode: boolean
): { merged: unknown; addedRecords: number; appliedRules: Set<string> } {
  const existingArr = Array.isArray(existingRaw) ? [...existingRaw] : [existingRaw];
  const existingHashes = new Set<string>();
  const existingCaseIds = new Set<string>();

  for (const item of existingArr) {
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      if (typeof obj.caseId === 'string') existingCaseIds.add(obj.caseId);
      const payloadToHash = 'payload' in obj ? obj.payload : obj;
      existingHashes.add(sha256(JSON.stringify(payloadToHash)));
    }
  }

  // 既存ファイルが純粋なオブジェクト配列（caseIdなし）なら rawPayloadArrayMode を自動維持
  const isPlainObjectArray =
    rawPayloadArrayMode ||
    (existingArr.length > 0 &&
      existingArr.every((x) => x && typeof x === 'object' && !('caseId' in (x as object))));

  let addedRecords = 0;
  const appliedRules = new Set<string>();

  for (const rec of generated) {
    if (existingCaseIds.has(rec.caseId)) continue;
    const payloadHash = sha256(JSON.stringify(rec.payload));
    if (existingHashes.has(payloadHash)) continue;

    existingHashes.add(payloadHash);
    existingCaseIds.add(rec.caseId);
    appliedRules.add(rec.ruleId);
    addedRecords++;

    if (isPlainObjectArray) {
      existingArr.push(rec.payload);
    } else {
      existingArr.push(rec);
    }
  }

  return { merged: existingArr, addedRecords, appliedRules };
}

function collectSchemaFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'bin' || entry.name === 'obj' || entry.name.startsWith('.')) {
        continue;
      }
      out.push(...collectSchemaFiles(full));
    } else if (entry.isFile() && /\.(cs|ts|json)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}
