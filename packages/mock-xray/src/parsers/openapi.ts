import type {
  FieldConstraints,
  PrimitiveType,
  UnifiedFieldIR,
  UnifiedModelIR,
  UnifiedSchemaIR,
} from '../types.js';

interface OpenApiSchemaObj {
  type?: string | string[];
  format?: string;
  nullable?: boolean;
  properties?: Record<string, OpenApiSchemaObj>;
  required?: string[];
  items?: OpenApiSchemaObj;
  allOf?: OpenApiSchemaObj[];
  $ref?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number | boolean;
  exclusiveMaximum?: number | boolean;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  enum?: (string | number)[];
}

export function parseOpenApiToIR(
  spec: Record<string, unknown>,
  filePath?: string
): UnifiedSchemaIR {
  const components = (spec.components as Record<string, unknown> | undefined) ?? {};
  const schemas = (components.schemas as Record<string, OpenApiSchemaObj> | undefined) ?? {};
  const models: UnifiedModelIR[] = [];

  for (const [modelName, rawSchema] of Object.entries(schemas)) {
    const resolved = flattenAllOf(rawSchema, schemas);
    if (resolved.type === 'object' || resolved.properties) {
      models.push(parseObjectSchema(modelName, resolved, schemas, filePath));
    }
  }

  return { version: '1.0', models };
}

function resolveRef(
  schema: OpenApiSchemaObj,
  allSchemas: Record<string, OpenApiSchemaObj>
): { resolved: OpenApiSchemaObj; refName?: string } {
  if (!schema.$ref) return { resolved: schema };
  const refName = schema.$ref.split('/').pop() ?? '';
  const target = allSchemas[refName];
  return target ? { resolved: target, refName } : { resolved: schema, refName };
}

function flattenAllOf(
  schema: OpenApiSchemaObj,
  allSchemas: Record<string, OpenApiSchemaObj>
): OpenApiSchemaObj {
  if (!schema.allOf || schema.allOf.length === 0) return schema;
  const mergedProps: Record<string, OpenApiSchemaObj> = { ...(schema.properties ?? {}) };
  const mergedReq = new Set<string>(schema.required ?? []);

  for (const part of schema.allOf) {
    const { resolved } = resolveRef(part, allSchemas);
    const sub = flattenAllOf(resolved, allSchemas);
    if (sub.properties) Object.assign(mergedProps, sub.properties);
    if (sub.required) sub.required.forEach((r) => mergedReq.add(r));
  }

  return {
    ...schema,
    type: 'object',
    properties: mergedProps,
    required: Array.from(mergedReq),
  };
}

function parseObjectSchema(
  modelName: string,
  schema: OpenApiSchemaObj,
  allSchemas: Record<string, OpenApiSchemaObj>,
  filePath?: string
): UnifiedModelIR {
  const requiredSet = new Set(schema.required ?? []);
  const props = schema.properties ?? {};
  const fields: UnifiedFieldIR[] = [];

  for (const [propName, propRaw] of Object.entries(props)) {
    fields.push(parseField(propName, propRaw, requiredSet.has(propName), allSchemas));
  }

  return {
    name: modelName,
    source: 'openapi',
    filePath,
    fields,
  };
}

function parseField(
  name: string,
  raw: OpenApiSchemaObj,
  required: boolean,
  allSchemas: Record<string, OpenApiSchemaObj>
): UnifiedFieldIR {
  const { resolved, refName } = resolveRef(raw, allSchemas);
  const typeArr = Array.isArray(resolved.type) ? resolved.type : resolved.type ? [resolved.type] : [];
  const nullable = Boolean(resolved.nullable || raw.nullable || typeArr.includes('null'));
  const primaryRawType = typeArr.find((t) => t !== 'null');

  const isArray = primaryRawType === 'array';
  const targetObj = isArray && resolved.items ? resolveRef(resolved.items, allSchemas).resolved : resolved;
  const targetRef = isArray && resolved.items ? resolveRef(resolved.items, allSchemas).refName : refName;

  const primitive = mapOpenApiPrimitive(targetObj, targetRef);
  const constraints: FieldConstraints = {
    min: typeof resolved.minimum === 'number' ? resolved.minimum : undefined,
    max: typeof resolved.maximum === 'number' ? resolved.maximum : undefined,
    exclusiveMin: resolved.exclusiveMinimum === true,
    exclusiveMax: resolved.exclusiveMaximum === true,
    minLength: resolved.minLength,
    maxLength: resolved.maxLength,
    minItems: resolved.minItems,
    maxItems: resolved.maxItems,
    pattern: resolved.pattern,
    format: targetObj.format,
    enumValues: targetObj.enum,
  };

  if (typeof resolved.exclusiveMinimum === 'number') {
    constraints.min = resolved.exclusiveMinimum;
    constraints.exclusiveMin = true;
  }
  if (typeof resolved.exclusiveMaximum === 'number') {
    constraints.max = resolved.exclusiveMaximum;
    constraints.exclusiveMax = true;
  }

  return {
    name,
    type: isArray ? 'array' : primitive,
    required,
    nullable,
    isArray,
    constraints,
    refType: targetRef,
    elementType: isArray ? primitive : undefined,
    enumMembers: targetObj.enum?.map((v) => ({ name: String(v), value: v })),
  };
}

function mapOpenApiPrimitive(schema: OpenApiSchemaObj, refName?: string): PrimitiveType {
  if (schema.enum && schema.enum.length > 0) return 'enum';
  const t = Array.isArray(schema.type) ? schema.type.find((x) => x !== 'null') : schema.type;
  if (t === 'integer') return 'integer';
  if (t === 'number') return 'number';
  if (t === 'boolean') return 'boolean';
  if (t === 'string') {
    if (schema.format === 'date-time' || schema.format === 'date') return 'datetime';
    if (schema.format === 'uuid') return 'uuid';
    return 'string';
  }
  if (t === 'object' || schema.properties || refName) return 'object';
  return 'unknown';
}
