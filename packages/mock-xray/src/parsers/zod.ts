import { parseZodSchemaContracts } from '@ai-in-the-loop/xray-core';
import type {
  FieldConstraints,
  PrimitiveType,
  UnifiedFieldIR,
  UnifiedModelIR,
  UnifiedSchemaIR,
} from '../types.js';

export function parseZodToIR(sourceCode: string, filePath?: string): UnifiedSchemaIR {
  const models: UnifiedModelIR[] = parseZodSchemaContracts(filePath ?? 'schema.ts', sourceCode).map((model) => ({
    name: model.name,
    source: 'zod',
    filePath,
    fields: model.fields.map(toField)
  }));
  return { version: '1.0', models };
}

function toField(field: ReturnType<typeof parseZodSchemaContracts>[number]['fields'][number]): UnifiedFieldIR {
  const constraints: FieldConstraints = {
    min: field.minimum,
    max: field.maximum,
    minLength: field.minLength,
    maxLength: field.maxLength,
    minItems: field.minItems,
    maxItems: field.maxItems,
    enumValues: field.enumValues,
    format: field.format,
    exclusiveMin: field.exclusiveMinimum,
    exclusiveMax: field.exclusiveMaximum
  };
  const isArray = field.type === 'array';
  return {
    name: field.name,
    type: field.type as PrimitiveType,
    required: !field.optional,
    nullable: field.nullable,
    isArray,
    constraints,
    refType: field.refType,
    elementType: field.elementType as PrimitiveType | undefined,
    enumMembers: field.enumValues?.map((value) => ({ name: value, value }))
  };
}
