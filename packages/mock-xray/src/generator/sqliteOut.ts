import { DatabaseSync } from 'node:sqlite';
import type {
  GeneratedRecord,
  PrimitiveType,
  UnifiedFieldIR,
  UnifiedModelIR,
  UnifiedSchemaIR,
} from '../types.js';

export interface SqliteExportResult {
  dbPath: string;
  tablesCreated: string[];
  rowsInserted: number;
  rejectedRows: { caseId: string; model: string; error: string }[];
}

export function exportFixturesToSqlite(
  dbPath: string,
  ir: UnifiedSchemaIR,
  matrix: Record<string, GeneratedRecord[]>
): SqliteExportResult {
  const db = new DatabaseSync(dbPath);
  const tablesCreated: string[] = [];
  const rejectedRows: { caseId: string; model: string; error: string }[] = [];
  let rowsInserted = 0;

  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = OFF;');

    // メタデータ管理テーブル（どのケースがどの行か追跡可能にする）
    db.exec(`
      CREATE TABLE IF NOT EXISTS _mock_xray_cases (
        case_id TEXT PRIMARY KEY,
        model_name TEXT NOT NULL,
        target_field TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        profile TEXT NOT NULL,
        description TEXT NOT NULL,
        insert_status TEXT NOT NULL,
        error_message TEXT
      );
    `);

    const insertMetaStmt = db.prepare(`
      INSERT OR REPLACE INTO _mock_xray_cases
      (case_id, model_name, target_field, rule_id, profile, description, insert_status, error_message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?);
    `);

    for (const model of ir.models) {
      const tableName = sanitizeIdentifier(model.name);
      const createSql = buildCreateTableSql(tableName, model);
      db.exec(`DROP TABLE IF EXISTS "${tableName}";`);
      db.exec(createSql);
      tablesCreated.push(tableName);

      const records = matrix[model.name] ?? [];
      const colNames = ['_case_id', ...model.fields.map((f) => sanitizeIdentifier(f.name))];
      const placeholders = colNames.map(() => '?').join(', ');
      const insertSql = `INSERT INTO "${tableName}" (${colNames.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders});`;
      const insertRowStmt = db.prepare(insertSql);

      for (const rec of records) {
        const values = [
          rec.caseId,
          ...model.fields.map((f) => serializeForSqlite(rec.payload[f.name], f)),
        ];

        try {
          insertRowStmt.run(...values);
          rowsInserted++;
          insertMetaStmt.run(
            rec.caseId,
            model.name,
            rec.targetField,
            rec.ruleId,
            rec.profile,
            rec.description,
            'INSERTED',
            null
          );
        } catch (err) {
          // NOT NULL制約違反など、DB制約自体が正しく異常系を弾いた記録も残す
          const msg = err instanceof Error ? err.message : String(err);
          rejectedRows.push({ caseId: rec.caseId, model: model.name, error: msg });
          insertMetaStmt.run(
            rec.caseId,
            model.name,
            rec.targetField,
            rec.ruleId,
            rec.profile,
            rec.description,
            'DB_CONSTRAINT_REJECTED',
            msg
          );
        }
      }
    }
  } finally {
    db.close();
  }

  return {
    dbPath,
    tablesCreated,
    rowsInserted,
    rejectedRows,
  };
}

function buildCreateTableSql(tableName: string, model: UnifiedModelIR): string {
  const cols: string[] = ['"_case_id" TEXT PRIMARY KEY'];

  for (const field of model.fields) {
    const colName = sanitizeIdentifier(field.name);
    const sqlType = mapToSqliteAffinity(field);
    // 必須かつ非Nullableなフィールドには NOT NULL を付与し、DBレベル制約検証を有効化
    const notNull = field.required && !field.nullable ? ' NOT NULL' : '';
    cols.push(`"${colName}" ${sqlType}${notNull}`);
  }

  return `CREATE TABLE "${tableName}" (\n  ${cols.join(',\n  ')}\n);`;
}

function mapToSqliteAffinity(field: UnifiedFieldIR): string {
  if (field.isArray || field.type === 'object') return 'TEXT'; // JSON文字列格納
  const map: Record<PrimitiveType, string> = {
    integer: 'INTEGER',
    boolean: 'INTEGER',
    number: 'REAL',
    string: 'TEXT',
    datetime: 'TEXT',
    uuid: 'TEXT',
    enum: 'TEXT',
    object: 'TEXT',
    array: 'TEXT',
    unknown: 'TEXT',
  };
  return map[field.type];
}

function serializeForSqlite(val: unknown, field: UnifiedFieldIR): string | number | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (field.isArray || typeof val === 'object') return JSON.stringify(val);
  if (typeof val === 'number' || typeof val === 'string') return val;
  return String(val);
}

function sanitizeIdentifier(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, '_');
}

