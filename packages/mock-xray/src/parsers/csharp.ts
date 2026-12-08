import type {
  FieldConstraints,
  PrimitiveType,
  UnifiedFieldIR,
  UnifiedModelIR,
  UnifiedSchemaIR,
} from '../types.js';

export function parseCSharpToIR(sourceCode: string, filePath?: string): UnifiedSchemaIR {
  const cleaned = stripComments(sourceCode);
  const enums = extractEnums(cleaned);
  const models: UnifiedModelIR[] = [];

  const typeRegex =
    /(?:public|internal)\s+(?:sealed\s+|partial\s+)?(?:class|record)\s+([A-Za-z_][A-Za-z0-9_]*)[^{]*\{/g;

  let match: RegExpExecArray | null;
  while ((match = typeRegex.exec(cleaned)) !== null) {
    const modelName = match[1]!;
    const body = extractBraceBlock(cleaned, match.index + match[0].length - 1);
    const fields = parseCSharpProperties(body, enums);
    models.push({
      name: modelName,
      source: 'csharp',
      filePath,
      fields,
    });
  }

  return { version: '1.0', models };
}

function stripComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

function extractBraceBlock(text: string, openBraceIdx: number): string {
  let depth = 0;
  for (let i = openBraceIdx; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(openBraceIdx + 1, i);
    }
  }
  return text.slice(openBraceIdx + 1);
}

function extractEnums(code: string): Map<string, { name: string; value: number }[]> {
  const map = new Map<string, { name: string; value: number }[]>();
  const enumRegex = /(?:public|internal)\s+enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/g;
  let m: RegExpExecArray | null;

  while ((m = enumRegex.exec(code)) !== null) {
    const enumName = m[1]!;
    const entries = m[2]!
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    let currentVal = 0;
    const members: { name: string; value: number }[] = [];

    for (const entry of entries) {
      const [rawName, rawVal] = entry.split('=').map((s) => s.trim());
      if (rawVal !== undefined && !Number.isNaN(Number(rawVal))) {
        currentVal = Number(rawVal);
      }
      members.push({ name: rawName ?? entry, value: currentVal });
      currentVal++;
    }
    map.set(enumName, members);
  }
  return map;
}

function parseCSharpProperties(
  body: string,
  enums: Map<string, { name: string; value: number }[]>
): UnifiedFieldIR[] {
  const fields: UnifiedFieldIR[] = [];
  const propRegex =
    /((?:\[[^\]]+\]\s*)*)public\s+(?:required\s+)?([A-Za-z0-9_<>\[\]\.\?]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{\s*get;/g;

  let m: RegExpExecArray | null;
  while ((m = propRegex.exec(body)) !== null) {
    const attrBlock = m[1] ?? '';
    const rawType = m[2]!.trim();
    const propName = m[3]!.trim();
    const hasRequiredKeyword = /public\s+required\s+/.test(m[0]);

    const nullable = rawType.endsWith('?');
    const baseType = nullable ? rawType.slice(0, -1) : rawType;

    // 配列 / List<T> / IEnumerable<T> 判定
    const collectionMatch = baseType.match(/^(?:List|IList|ICollection|IEnumerable|IReadOnlyList)<(.+)>$/);
    const arrayBracketMatch = baseType.match(/^(.+)\[\]$/);
    const isArray = Boolean(collectionMatch || arrayBracketMatch);
    const innerRaw = (collectionMatch ? collectionMatch[1] : arrayBracketMatch ? arrayBracketMatch[1] : baseType) ?? baseType;
    const cleanInner = innerRaw.endsWith('?') ? innerRaw.slice(0, -1) : innerRaw;

    const constraints = parseDataAnnotations(attrBlock, cleanInner);
    const hasRequiredAttr = /\[Required(?:\([^\)]*\))?\]/.test(attrBlock);
    const isValueType = ['int', 'long', 'short', 'byte', 'decimal', 'double', 'float', 'bool', 'DateTime', 'DateTimeOffset', 'Guid'].includes(cleanInner) || enums.has(cleanInner);
    const required = hasRequiredKeyword || hasRequiredAttr || (isValueType && !nullable);

    const primitive = mapCSharpPrimitive(cleanInner, enums);
    const enumMembers = enums.get(cleanInner);
    if (enumMembers) {
      constraints.enumValues = enumMembers.map((e) => e.value);
    }

    fields.push({
      name: propName,
      type: isArray ? 'array' : primitive,
      required,
      nullable,
      isArray,
      constraints,
      refType: primitive === 'object' ? cleanInner : undefined,
      elementType: isArray ? primitive : undefined,
      enumMembers,
    });
  }

  return fields;
}

function parseDataAnnotations(attrs: string, typeName: string): FieldConstraints {
  const constraints: FieldConstraints = {};

  const strLen = attrs.match(/\bStringLength\(\s*(\d+)(?:\s*,\s*MinimumLength\s*=\s*(\d+))?/);
  if (strLen) {
    constraints.maxLength = Number(strLen[1]);
    if (strLen[2]) constraints.minLength = Number(strLen[2]);
  }

  const maxLen = attrs.match(/\bMaxLength\(\s*(\d+)/);
  if (maxLen) constraints.maxLength = Number(maxLen[1]);

  const minLen = attrs.match(/\bMinLength\(\s*(\d+)/);
  if (minLen) constraints.minLength = Number(minLen[1]);

  const range = attrs.match(/\bRange\(\s*(?:typeof\([^,]+,\s*)?"?(-?\d+(?:\.\d+)?)"?\s*,\s*"?(-?\d+(?:\.\d+)?)"?/);
  if (range) {
    constraints.min = Number(range[1]);
    constraints.max = Number(range[2]);
  }

  const decCol = attrs.match(/decimal\(\s*(\d+)\s*,\s*(\d+)\s*\)/i);
  if (decCol) {
    constraints.precision = Number(decCol[1]);
    constraints.scale = Number(decCol[2]);
  } else if (typeName === 'decimal') {
    constraints.precision = 18;
    constraints.scale = 2;
    constraints.format = 'decimal';
  }

  if (attrs.includes('[EmailAddress')) constraints.format = 'email';
  return constraints;
}

function mapCSharpPrimitive(
  typeName: string,
  enums: Map<string, { name: string; value: number }[]>
): PrimitiveType {
  if (enums.has(typeName)) return 'enum';
  switch (typeName) {
    case 'string':
      return 'string';
    case 'int':
    case 'long':
    case 'short':
    case 'byte':
      return 'integer';
    case 'decimal':
    case 'double':
    case 'float':
      return 'number';
    case 'bool':
      return 'boolean';
    case 'DateTime':
    case 'DateTimeOffset':
    case 'DateOnly':
      return 'datetime';
    case 'Guid':
      return 'uuid';
    default:
      return 'object';
  }
}
