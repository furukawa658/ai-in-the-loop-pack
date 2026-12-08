import type {
  FieldConstraints,
  PrimitiveType,
  UnifiedFieldIR,
  UnifiedModelIR,
  UnifiedSchemaIR,
} from '../types.js';

export function parseZodToIR(sourceCode: string, filePath?: string): UnifiedSchemaIR {
  const cleaned = sourceCode
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  const models: UnifiedModelIR[] = [];
  const schemaDeclRegex =
    /(?:export\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*z\.object\s*\(\s*\{/g;

  let m: RegExpExecArray | null;
  while ((m = schemaDeclRegex.exec(cleaned)) !== null) {
    const schemaName = m[1]!;
    const openBraceIdx = m.index + m[0].length - 1;
    const objectBody = extractBalanced(cleaned, openBraceIdx, '{', '}');
    const fields = parseZodObjectBody(objectBody);

    models.push({
      name: schemaName,
      source: 'zod',
      filePath,
      fields,
    });
  }

  return { version: '1.0', models };
}

function extractBalanced(text: string, startIdx: number, openCh: string, closeCh: string): string {
  let depth = 0;
  for (let i = startIdx; i < text.length; i++) {
    if (text[i] === openCh) depth++;
    else if (text[i] === closeCh) {
      depth--;
      if (depth === 0) return text.slice(startIdx + 1, i);
    }
  }
  return text.slice(startIdx + 1);
}

function parseZodObjectBody(body: string): UnifiedFieldIR[] {
  const entries = splitTopLevelEntries(body);
  const fields: UnifiedFieldIR[] = [];

  for (const entry of entries) {
    const colonIdx = entry.indexOf(':');
    if (colonIdx === -1) continue;
    const name = entry.slice(0, colonIdx).trim().replace(/^['"]|['"]$/g, '');
    const expr = entry.slice(colonIdx + 1).trim();
    if (!name || !expr) continue;

    fields.push(parseZodFieldExpr(name, expr));
  }

  return fields;
}

function splitTopLevelEntries(body: string): string[] {
  const result: string[] = [];
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let current = '';

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen--;
    else if (ch === '{') depthBrace++;
    else if (ch === '}') depthBrace--;
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket--;

    if (ch === ',' && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      if (current.trim()) result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

function parseZodFieldExpr(name: string, expr: string): UnifiedFieldIR {
  const isNullish = /\.nullish\s*\(/.test(expr);
  const nullable = isNullish || /\.nullable\s*\(/.test(expr);
  const optional = isNullish || /\.optional\s*\(/.test(expr);
  const isArray = /^z\.array\s*\(/.test(expr) || /\[\s*\]/.test(expr);

  const constraints: FieldConstraints = {};
  let type: PrimitiveType = 'unknown';
  let elementType: PrimitiveType | undefined;
  let refType: string | undefined;

  const targetExpr = isArray ? extractInnerArrayExpr(expr) : expr;

  if (/z\.string\s*\(/.test(targetExpr)) {
    type = 'string';
    if (/\.email\s*\(/.test(targetExpr)) constraints.format = 'email';
    if (/\.uuid\s*\(/.test(targetExpr)) {
      type = 'uuid';
      constraints.format = 'uuid';
    }
    if (/\.datetime\s*\(/.test(targetExpr)) {
      type = 'datetime';
      constraints.format = 'date-time';
    }
    const minM = targetExpr.match(/\.min\s*\(\s*(\d+)/);
    const maxM = targetExpr.match(/\.max\s*\(\s*(\d+)/);
    const lenM = targetExpr.match(/\.length\s*\(\s*(\d+)/);
    if (minM) constraints.minLength = Number(minM[1]);
    if (maxM) constraints.maxLength = Number(maxM[1]);
    if (lenM) {
      constraints.minLength = Number(lenM[1]);
      constraints.maxLength = Number(lenM[1]);
    }
  } else if (/z\.number\s*\(/.test(targetExpr) || /z\.coerce\.number\s*\(/.test(targetExpr)) {
    type = /\.int\s*\(/.test(targetExpr) ? 'integer' : 'number';
    const minM = targetExpr.match(/\.min\s*\(\s*(-?\d+(?:\.\d+)?)/);
    const maxM = targetExpr.match(/\.max\s*\(\s*(-?\d+(?:\.\d+)?)/);
    if (minM) constraints.min = Number(minM[1]);
    if (maxM) constraints.max = Number(maxM[1]);
    if (/\.positive\s*\(/.test(targetExpr)) {
      constraints.min = 0;
      constraints.exclusiveMin = true;
    }
    if (/\.nonnegative\s*\(/.test(targetExpr)) {
      constraints.min = 0;
    }
  } else if (/z\.boolean\s*\(/.test(targetExpr)) {
    type = 'boolean';
  } else if (/z\.date\s*\(/.test(targetExpr) || /z\.iso\.datetime\s*\(/.test(targetExpr)) {
    type = 'datetime';
  } else if (/z\.uuid\s*\(/.test(targetExpr)) {
    type = 'uuid';
  } else if (/z\.enum\s*\(\s*\[([^\]]+)\]/.test(targetExpr)) {
    type = 'enum';
    const enumMatch = targetExpr.match(/z\.enum\s*\(\s*\[([^\]]+)\]/);
    if (enumMatch) {
      constraints.enumValues = enumMatch[1]!
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
    }
  } else if (/^[A-Za-z_][A-Za-z0-9_]*Schema/.test(targetExpr)) {
    type = 'object';
    refType = targetExpr.match(/^([A-Za-z_][A-Za-z0-9_]*)/)?.[1];
  }

  if (isArray) {
    elementType = type;
    type = 'array';
    const outerChain = expr.slice(expr.indexOf(')') + 1);
    const minItemsM = outerChain.match(/\.min\s*\(\s*(\d+)/);
    const maxItemsM = outerChain.match(/\.max\s*\(\s*(\d+)/);
    if (minItemsM) constraints.minItems = Number(minItemsM[1]);
    if (maxItemsM) constraints.maxItems = Number(maxItemsM[1]);
  }

  return {
    name,
    type,
    required: !optional,
    nullable,
    isArray,
    constraints,
    refType,
    elementType,
    enumMembers: constraints.enumValues?.map((v) => ({ name: String(v), value: v })),
  };
}

function extractInnerArrayExpr(expr: string): string {
  const start = expr.indexOf('(');
  if (start === -1) return expr;
  return extractBalanced(expr, start, '(', ')');
}
