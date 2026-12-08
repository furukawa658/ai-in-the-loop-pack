export type SchemaSourceType = 'openapi' | 'csharp' | 'zod';

export type PrimitiveType =
  | 'string'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'datetime'
  | 'uuid'
  | 'enum'
  | 'object'
  | 'array'
  | 'unknown';

export type EdgeRuleId =
  | 'MOCK-001' // 数値境界
  | 'MOCK-002' // 浮動小数点・金額精度
  | 'MOCK-003' // 文字列長・空白
  | 'MOCK-004' // サロゲートペア・絵文字
  | 'MOCK-005' // 日本語機種依存文字・波ダッシュ
  | 'MOCK-006' // 制御文字・改行・インジェクション風
  | 'MOCK-007' // 日時・タイムゾーン境界
  | 'MOCK-008' // NULL / Undefined / 欠損
  | 'MOCK-009' // 配列・ページネーション境界
  | 'MOCK-010'; // Enum・識別子境界

export type MockProfile = 'happy' | 'boundary' | 'evil' | 'null-storm' | 'all';

export interface FieldConstraints {
  min?: number;
  max?: number;
  exclusiveMin?: boolean;
  exclusiveMax?: boolean;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  format?: string; // 'email' | 'uuid' | 'date-time' | 'date' | 'decimal' | 'int32' | 'int64'
  enumValues?: (string | number)[];
  precision?: number; // C# decimal(18, 2) 等
  scale?: number;
}

export interface UnifiedFieldIR {
  name: string;
  type: PrimitiveType;
  required: boolean;
  nullable: boolean;
  isArray: boolean;
  constraints: FieldConstraints;
  refType?: string; // ネストされたオブジェクト型名
  elementType?: PrimitiveType;
  enumMembers?: { name: string; value: string | number }[];
}

export interface UnifiedModelIR {
  name: string;
  source: SchemaSourceType;
  filePath?: string;
  fields: UnifiedFieldIR[];
}

export interface UnifiedSchemaIR {
  version: '1.0';
  models: UnifiedModelIR[];
}

export interface EdgeVectorCase {
  ruleId: EdgeRuleId;
  tag: string;
  profile: Exclude<MockProfile, 'all'>;
  value: unknown;
  omitKey?: boolean; // true の場合、JSONオブジェクトからキー自体を削除する
  description: string;
}

export interface GeneratedRecord {
  caseId: string;
  targetField: string;
  ruleId: EdgeRuleId | 'HAPPY-000';
  tag: string;
  profile: Exclude<MockProfile, 'all'>;
  description: string;
  payload: Record<string, unknown>;
}
