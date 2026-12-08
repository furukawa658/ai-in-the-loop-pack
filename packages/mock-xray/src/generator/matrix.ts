import type {
  GeneratedRecord,
  MockProfile,
  UnifiedFieldIR,
  UnifiedModelIR,
  UnifiedSchemaIR,
} from '../types.js';
import { buildFieldEdgeVectors, buildHappyValue } from './vectors.js';

export interface MatrixOptions {
  profile?: MockProfile;
  includeNestedModels?: boolean;
}

export function generateFixtureMatrix(
  ir: UnifiedSchemaIR,
  options: MatrixOptions = {}
): Record<string, GeneratedRecord[]> {
  const profile = options.profile ?? 'all';
  const modelMap = new Map<string, UnifiedModelIR>();
  for (const m of ir.models) modelMap.set(m.name, m);

  const output: Record<string, GeneratedRecord[]> = {};

  for (const model of ir.models) {
    output[model.name] = generateModelRecords(model, modelMap, profile, new Set());
  }

  return output;
}

function buildBaseHappyObject(
  model: UnifiedModelIR,
  modelMap: Map<string, UnifiedModelIR>,
  visited: Set<string>
): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  if (visited.has(model.name)) return obj;

  const nextVisited = new Set(visited);
  nextVisited.add(model.name);

  for (const field of model.fields) {
    if (field.type === 'object' && field.refType && modelMap.has(field.refType)) {
      const nested = buildBaseHappyObject(modelMap.get(field.refType)!, modelMap, nextVisited);
      obj[field.name] = field.isArray ? [nested] : nested;
    } else {
      obj[field.name] = buildHappyValue(field);
    }
  }
  return obj;
}

function generateModelRecords(
  model: UnifiedModelIR,
  modelMap: Map<string, UnifiedModelIR>,
  profile: MockProfile,
  visited: Set<string>
): GeneratedRecord[] {
  const records: GeneratedRecord[] = [];
  const baseHappy = buildBaseHappyObject(model, modelMap, visited);

  // 0. ベースライン正常系レコード
  if (profile === 'happy' || profile === 'all') {
    records.push({
      caseId: `${model.name}__HAPPY_000`,
      targetField: '*',
      ruleId: 'HAPPY-000',
      tag: 'baseline_happy',
      profile: 'happy',
      description: '全フィールド正常値ベースライン',
      payload: structuredClone(baseHappy),
    });
  }

  if (profile === 'happy') return records;

  // 1. One-at-a-Time 決定論的エッジケース展開
  for (const field of model.fields) {
    const vectors = buildFieldEdgeVectors(field);

    for (const vec of vectors) {
      if (profile !== 'all' && vec.profile !== profile) continue;

      const mutated = structuredClone(baseHappy);
      if (vec.omitKey) {
        delete mutated[field.name];
      } else {
        mutated[field.name] = vec.value;
      }

      records.push({
        caseId: `${model.name}__${field.name}__${vec.tag}`,
        targetField: field.name,
        ruleId: vec.ruleId,
        tag: vec.tag,
        profile: vec.profile,
        description: vec.description,
        payload: mutated,
      });
    }
  }

  // 2. 複合ケース: Null-Storm（全Nullable/Optionalフィールド一斉null化）
  if (profile === 'null-storm' || profile === 'all') {
    const stormPayload = structuredClone(baseHappy);
    let mutatedCount = 0;
    for (const field of model.fields) {
      if (field.nullable || !field.required) {
        stormPayload[field.name] = null;
        mutatedCount++;
      }
    }
    if (mutatedCount > 0) {
      records.push({
        caseId: `${model.name}__ALL__null_storm`,
        targetField: '*',
        ruleId: 'MOCK-008',
        tag: 'compound_null_storm',
        profile: 'null-storm',
        description: `全Nullable/任意フィールド (${mutatedCount}項目) を一斉に null 化`,
        payload: stormPayload,
      });
    }
  }

  // 3. 複合ケース: Japanese-Chaos（全文字列フィールドへサロゲートペア・機種依存文字一斉注入）
  if (profile === 'boundary' || profile === 'evil' || profile === 'all') {
    const jpChaosPayload = structuredClone(baseHappy);
    let strCount = 0;
    for (const field of model.fields) {
      if (field.type === 'string' && !field.isArray && !field.constraints.format) {
        const maxLen = field.constraints.maxLength ?? 32;
        const sample = '𠮷野家㈱髙﨑①〜👨‍👩‍👧‍👦';
        jpChaosPayload[field.name] = Array.from(sample).slice(0, maxLen).join('');
        strCount++;
      }
    }
    if (strCount > 0) {
      records.push({
        caseId: `${model.name}__ALL__japanese_chaos`,
        targetField: '*',
        ruleId: 'MOCK-004',
        tag: 'compound_japanese_chaos',
        profile: 'boundary',
        description: `全文字列フィールド (${strCount}項目) にサロゲートペア・CP932文字を一斉注入`,
        payload: jpChaosPayload,
      });
    }
  }

  return records;
}

export function getFieldSummary(field: UnifiedFieldIR): string {
  return `${field.name}: ${field.type}${field.isArray ? '[]' : ''}${field.nullable ? '?' : ''}`;
}
