import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ContractChange, ContractChangeKind, FieldShape, ImpactSpan, Unresolved } from "@ai-in-the-loop/xray-core";
import { parseOpenApi } from "./parser.js";
import { HTTP_METHODS, type ParsedOpenApi } from "./types.js";

type Json = Record<string, unknown>;

export interface ContractSchema {
  name: string;
  fields: Record<string, FieldShape>;
  root?: FieldShape;
  aliasOf?: string;
  recursive: boolean;
  unmatchable?: string;
  // Canonical text of everything a field or the schema declares, to catch changes that are not compared.
  raw: Map<string, string>;
}

export interface ContractDiff {
  changes: ContractChange[];
  before: Record<string, ContractSchema>;
  after: Record<string, ContractSchema>;
  unresolved: Unresolved[];
}

const DOC_KEYS = new Set(["description", "summary", "example", "examples", "title", "externalDocs", "tags"]);

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const refName = (value: unknown): string | undefined =>
  typeof value === "string" && value.startsWith("#/components/schemas/") ? value.slice("#/components/schemas/".length).replace(/~1/g, "/").replace(/~0/g, "~") : undefined;

function componentSchemas(root: Json): Json {
  const components = isObject(root.components) ? root.components : {};
  return isObject(components.schemas) ? components.schemas : {};
}

// Follows pure $ref aliases; returns undefined with a reason when the chain cannot be followed.
function follow(name: string, schemas: Json): { name: string; schema: Json } | { reason: string } {
  const seen = new Set<string>();
  let current = name;
  for (;;) {
    if (seen.has(current)) return { reason: `circular $ref: ${[...seen, current].join(" -> ")}` };
    seen.add(current);
    const schema = schemas[current];
    if (!isObject(schema)) return { reason: `unresolved $ref: ${current}` };
    const target = refName(schema.$ref);
    if (!target || schema.properties) return { name: current, schema };
    current = target;
  }
}

function reaches(start: string, schemas: Json): boolean {
  const seen = new Set<unknown>();
  const queue: unknown[] = [schemas[start]];
  while (queue.length > 0) {
    const value = queue.pop();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    const target = refName((value as Json).$ref);
    if (target === start) return true;
    if (target) queue.push(schemas[target]);
    queue.push(...Object.values(value));
  }
  return false;
}

interface Shaped { shape: FieldShape; object?: Json; reason?: string }

function shapeOf(raw: unknown, schemas: Json, required: boolean, visited: Set<unknown>): Shaped {
  const unknown = (reason: string): Shaped => ({ shape: { type: "unknown", required, nullable: false }, reason });
  if (!isObject(raw)) return unknown("schema is not an object");
  if (visited.has(raw)) return unknown("recursive inline schema");
  const next = new Set(visited).add(raw);
  const nullableFlag = raw.nullable === true;

  const alternatives = [raw.anyOf, raw.oneOf].find(Array.isArray) as unknown[] | undefined;
  if (alternatives) {
    const nonNull = alternatives.filter((item) => !(isObject(item) && item.type === "null"));
    if (nonNull.length !== 1 || nonNull.length === alternatives.length) return unknown("anyOf/oneOf composition is not compared");
    const inner = shapeOf(nonNull[0], schemas, required, next);
    return { ...inner, shape: { ...inner.shape, nullable: true } };
  }
  if (Array.isArray(raw.allOf)) {
    const [only] = raw.allOf;
    if (raw.allOf.length !== 1 || !isObject(only) || !refName(only.$ref)) return unknown("allOf composition is not compared");
    const inner = shapeOf(only, schemas, required, next);
    return { ...inner, shape: { ...inner.shape, nullable: inner.shape.nullable || nullableFlag } };
  }

  const target = refName(raw.$ref);
  if (target) {
    const resolved = follow(target, schemas);
    if ("reason" in resolved) return unknown(resolved.reason);
    if (resolved.schema.properties || resolved.schema.type === "object") {
      return { shape: { type: "object", required, nullable: nullableFlag, ref: resolved.name } };
    }
    const inner = shapeOf(resolved.schema, schemas, required, next);
    return { ...inner, shape: { ...inner.shape, ref: resolved.name, nullable: inner.shape.nullable || nullableFlag } };
  }
  if (typeof raw.$ref === "string") return unknown(`external $ref is not followed: ${raw.$ref}`);

  const types = (Array.isArray(raw.type) ? raw.type : raw.type === undefined ? [] : [raw.type]).map(String);
  const values = Array.isArray(raw.enum) ? raw.enum : raw.const !== undefined ? [raw.const] : undefined;
  const nullable = nullableFlag || types.includes("null") || Boolean(values?.includes(null));
  let type = types.find((item) => item !== "null") ?? (raw.properties ? "object" : values ? typeof values.find((item) => item !== null) : "unknown");
  if (types.filter((item) => item !== "null").length > 1) return unknown("multiple types are not compared");
  let reason: string | undefined;
  if (type === "array") {
    const item = shapeOf(raw.items, schemas, true, next);
    type = `array<${item.shape.ref ?? item.shape.type}>`;
    reason = item.reason;
  }
  const shape: FieldShape = { type, required, nullable };
  if (typeof raw.format === "string") shape.format = raw.format;
  if (values) shape.enum = values.filter((item) => item !== null).map(String).sort();
  return { shape, ...(type === "object" && raw.properties ? { object: raw } : {}), ...(reason ? { reason } : {}) };
}

// Merges object members of allOf into one property set.
function merge(schema: Json, schemas: Json, visited: Set<unknown>): { object: Json; rest: Json } | { reason: string } {
  if (visited.has(schema)) return { reason: "circular allOf" };
  const next = new Set(visited).add(schema);
  const { allOf, properties, required, ...rest } = schema;
  const merged = { properties: {} as Json, required: [] as unknown[] };
  const others: Json = { ...rest };
  for (const member of Array.isArray(allOf) ? allOf : []) {
    let source = member;
    const target = isObject(member) ? refName(member.$ref) : undefined;
    if (target) {
      const resolved = follow(target, schemas);
      if ("reason" in resolved) return resolved;
      source = resolved.schema;
    }
    if (!isObject(source) || (source.type !== undefined && source.type !== "object") || source.anyOf || source.oneOf) {
      return { reason: "allOf member is not a plain object" };
    }
    const inner = merge(source, schemas, next);
    if ("reason" in inner) return inner;
    Object.assign(merged.properties, inner.object.properties);
    merged.required.push(...inner.object.required as unknown[]);
    Object.assign(others, inner.rest);
  }
  if (isObject(properties)) Object.assign(merged.properties, properties);
  if (Array.isArray(required)) merged.required.push(...required);
  return { object: merged, rest: others };
}

function describeSchema(name: string, schemas: Json): ContractSchema {
  const result: ContractSchema = { name, fields: {}, recursive: reaches(name, schemas), raw: new Map() };
  const resolved = follow(name, schemas);
  if ("reason" in resolved) return { ...result, unmatchable: resolved.reason };
  if (resolved.name !== name) result.aliasOf = resolved.name;

  const walk = (node: Json, prefix: string, visited: Set<unknown>): void => {
    const required = new Set(Array.isArray(node.required) ? node.required.map(String) : []);
    for (const [key, value] of Object.entries(isObject(node.properties) ? node.properties : {})) {
      const field = prefix + key;
      const shaped = shapeOf(value, schemas, required.has(key), visited);
      result.fields[field] = shaped.reason ? { ...shaped.shape, type: `unknown(${shaped.reason})` } : shaped.shape;
      if (shaped.object && isObject(value)) {
        const { properties: _properties, required: _required, ...own } = value;
        result.raw.set(field, canonical(remainder(own)));
      } else result.raw.set(field, canonical(remainder(value)));
      if (shaped.object && !visited.has(shaped.object)) walk(shaped.object, `${field}.`, new Set(visited).add(shaped.object));
    }
  };

  if (resolved.schema.properties || Array.isArray(resolved.schema.allOf)) {
    const merged = merge(resolved.schema, schemas, new Set());
    if ("reason" in merged) return { ...result, unmatchable: merged.reason };
    result.raw.set("", canonical(remainder(merged.rest)));
    walk(merged.object, "", new Set([resolved.schema]));
  } else {
    const shaped = shapeOf(resolved.schema, schemas, true, new Set());
    if (shaped.reason) result.unmatchable = shaped.reason;
    result.root = shaped.shape;
    result.raw.set("", canonical(remainder(resolved.schema)));
  }
  return result;
}

const MAX_CONTAINERS = 50;

// Every place a schema appears inside another one, so nested changes reach their containers.
// Shared references can multiply paths without bound, so the search stops at a fixed count.
function containers(name: string, described: ContractSchema[]): { found: Array<{ schema: string; prefix: string }>; truncated: boolean } {
  const found: Array<{ schema: string; prefix: string }> = [];
  const queue = [{ name, suffix: "", trail: new Set([name]) }];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]!;
    for (const parent of described) {
      if (current.trail.has(parent.name)) continue;
      for (const [field, shape] of Object.entries(parent.fields)) {
        if (shape.ref !== current.name && shape.type !== `array<${current.name}>`) continue;
        if (found.length >= MAX_CONTAINERS) return { found, truncated: true };
        const prefix = current.suffix ? `${field}.${current.suffix}` : field;
        found.push({ schema: parent.name, prefix });
        queue.push({ name: parent.name, suffix: prefix, trail: new Set(current.trail).add(parent.name) });
      }
    }
  }
  return { found, truncated: false };
}

function spanOf(parsed: ParsedOpenApi, file: string, pointer: string[]): ImpactSpan {
  for (let length = pointer.length; length > 0; length -= 1) {
    const pair = parsed.findPair(pointer.slice(0, length));
    if (!pair) continue;
    const location = parsed.location(pair);
    return { ...location, file, line: location?.line ?? 1, column: location?.column ?? 1 };
  }
  return { file, line: 1, column: 1 };
}

const toPointer = (segments: string[]): string => `#/${segments.map((item) => item.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;

function propertyPointer(schema: string, field: string): string[] {
  return ["components", "schemas", schema, ...field.split(".").flatMap((part) => ["properties", part])];
}

// Maps whose keys are names chosen by the author, so documentation-like keys in them are real members.
const NAME_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "content", "responses", "headers"]);

function canonical(value: unknown, visited = new Set<unknown>(), names = false): string {
  if (!value || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (visited.has(value)) return '"<cycle>"';
  const next = new Set(visited).add(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item, next)).join(",")}]`;
  const entries = Object.entries(value).filter(([key]) => names || !DOC_KEYS.has(key)).sort(([left], [right]) => left < right ? -1 : 1);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item, next, !names && NAME_MAPS.has(key))}`).join(",")}}`;
}

// Drops the keywords that are already compared, leaving the ones that would otherwise go unnoticed.
function remainder(value: unknown): unknown {
  if (!isObject(value)) return value;
  const alternatives = [value.anyOf, value.oneOf].find(Array.isArray) as unknown[] | undefined;
  const nonNull = alternatives?.filter((item) => !(isObject(item) && item.type === "null"));
  if (alternatives && nonNull?.length === 1 && alternatives.length > 1) {
    const { anyOf: _anyOf, oneOf: _oneOf, ...rest } = value;
    return remainder({ ...rest, ...(nonNull[0] as Json) });
  }
  if (Array.isArray(value.allOf) && value.allOf.length === 1) {
    const { allOf, ...rest } = value;
    return remainder({ ...rest, ...(allOf[0] as Json) });
  }
  const { type: _type, format: _format, enum: _enum, const: _const, nullable: _nullable, $ref: _ref, items, ...rest } = value;
  if (!isObject(items)) return rest;
  const { type: _itemType, $ref: _itemRef, ...inner } = items;
  return { ...rest, items: inner };
}

// Everything outside components.schemas that shapes a request or response.
function outsideSchemas(root: Json): Map<string, { segments: string[]; text: string }> {
  const output = new Map<string, { segments: string[]; text: string }>();
  const add = (segments: string[], value: unknown): void => { output.set(toPointer(segments), { segments, text: canonical(value) }); };
  for (const [route, item] of Object.entries(isObject(root.paths) ? root.paths : {})) {
    if (!isObject(item)) continue;
    for (const [method, operation] of Object.entries(item)) {
      if (!HTTP_METHODS.has(method) || !isObject(operation)) continue;
      add(["paths", route, method], { shared: item.parameters, parameters: operation.parameters, requestBody: operation.requestBody, responses: operation.responses });
    }
  }
  const components = isObject(root.components) ? root.components : {};
  for (const section of ["parameters", "requestBodies", "responses", "headers"]) {
    for (const [name, value] of Object.entries(isObject(components[section]) ? components[section] as Json : {})) add(["components", section, name], value);
  }
  return output;
}

export function diffOpenApiContract(baseFile: string, baseSource: string, headFile: string, headSource: string): ContractDiff {
  const base = parseOpenApi(baseFile, baseSource);
  const head = parseOpenApi(headFile, headSource);
  const baseSchemas = componentSchemas(base.root);
  const headSchemas = componentSchemas(head.root);
  const describeAll = (schemas: Json): Record<string, ContractSchema> =>
    Object.fromEntries(Object.keys(schemas).map((name) => [name, describeSchema(name, schemas)]));
  const before = describeAll(baseSchemas);
  const after = describeAll(headSchemas);
  const changes: ContractChange[] = [];
  const unresolved: Unresolved[] = [];

  const add = (kind: ContractChangeKind, schema: string, segments: string[], options: { property?: string; before?: FieldShape; after?: FieldShape } = {}): void => {
    const removed = kind === "schema_removed" || kind === "property_removed";
    const recursive = after[schema]?.recursive || before[schema]?.recursive;
    const aliases = [...new Set([...Object.values(before), ...Object.values(after)].filter((item) => item.aliasOf === schema).map((item) => item.name))];
    const property = options.property;
    const reached = property === undefined ? undefined : containers(schema, Object.values(removed ? before : after));
    const usedBy = (reached?.found ?? []).map((item) => ({ schema: item.schema, property: `${item.prefix}.${property}` }));
    if (reached?.truncated) unresolved.push({ reason: `${schema}.${property}: referenced through too many paths; only the first ${MAX_CONTAINERS} are traced` });
    changes.push({
      id: [kind, schema, options.property].filter(Boolean).join(":"),
      kind,
      schema,
      ...(aliases.length > 0 ? { aliases } : {}),
      ...(usedBy.length > 0 ? { usedBy } : {}),
      ...options,
      pointer: toPointer(segments),
      span: removed ? spanOf(base, baseFile, segments) : spanOf(head, headFile, segments),
      ...(recursive ? { recursive: true } : {})
    });
  };

  const compare = (schema: string, property: string | undefined, left: FieldShape, right: FieldShape): void => {
    const segments = property ? propertyPointer(schema, property) : ["components", "schemas", schema];
    const options = { ...(property ? { property } : {}), before: left, after: right };
    if (left.type !== right.type || left.ref !== right.ref || left.format !== right.format) add("type", schema, segments, options);
    if (left.required !== right.required) add("required", schema, segments, options);
    if (left.nullable !== right.nullable) add("nullable", schema, segments, options);
    if (JSON.stringify(left.enum) !== JSON.stringify(right.enum)) add("enum", schema, segments, options);
  };

  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const left = Object.hasOwn(before, name) ? before[name] : undefined;
    const right = Object.hasOwn(after, name) ? after[name] : undefined;
    const segments = ["components", "schemas", name];
    if (!left || !right) {
      const side = right ?? left!;
      add(right ? "schema_added" : "schema_removed", name, segments);
      if (side.unmatchable) unresolved.push({ reason: `${name}: ${side.unmatchable}`, span: right ? spanOf(head, headFile, segments) : spanOf(base, baseFile, segments) });
      continue;
    }
    // An unchanged alias is reported through the schema it points to.
    if (left.aliasOf && left.aliasOf === right.aliasOf && Object.hasOwn(before, left.aliasOf) && Object.hasOwn(after, left.aliasOf)) continue;
    const changed = canonical(baseSchemas[name]) !== canonical(headSchemas[name]);
    const blocked = right.unmatchable ?? left.unmatchable;
    if (blocked) {
      if (changed) unresolved.push({ reason: `${name}: ${blocked}`, span: spanOf(head, headFile, segments) });
      continue;
    }
    if (left.root && right.root) compare(name, undefined, left.root, right.root);
    else if (left.root || right.root) add("type", name, segments, { before: left.root ?? { type: "object", required: true, nullable: false }, after: right.root ?? { type: "object", required: true, nullable: false } });
    for (const field of new Set([...Object.keys(left.fields), ...Object.keys(right.fields)])) {
      const old = Object.hasOwn(left.fields, field) ? left.fields[field] : undefined;
      const current = Object.hasOwn(right.fields, field) ? right.fields[field] : undefined;
      if (!old) add("property_added", name, propertyPointer(name, field), { property: field, after: current! });
      else if (!current) add("property_removed", name, propertyPointer(name, field), { property: field, before: old });
      else compare(name, field, old, current);
      for (const shape of [old, current]) {
        if (shape?.type.startsWith("unknown(") && changed) {
          unresolved.push({ reason: `${name}.${field}: ${shape.type.slice(8, -1)}`, span: spanOf(head, headFile, propertyPointer(name, field)) });
          break;
        }
      }
    }
    for (const key of new Set([...left.raw.keys(), ...right.raw.keys()])) {
      if (left.raw.get(key) === right.raw.get(key)) continue;
      // An added or removed field is already reported as such.
      if (key && (!left.raw.has(key) || !right.raw.has(key))) continue;
      unresolved.push({
        reason: `${key ? `${name}.${key}` : name} changed in a way that is not compared (constraints, items, or other keywords)`,
        span: spanOf(head, headFile, key ? propertyPointer(name, key) : segments)
      });
    }
  }

  const baseOutside = outsideSchemas(base.root);
  const headOutside = outsideSchemas(head.root);
  for (const pointer of new Set([...baseOutside.keys(), ...headOutside.keys()])) {
    const left = baseOutside.get(pointer);
    const right = headOutside.get(pointer);
    if (left?.text === right?.text) continue;
    const segments = (right ?? left)!.segments;
    unresolved.push({
      reason: `${pointer} changed outside components.schemas; only component schemas are traced`,
      span: right ? spanOf(head, headFile, segments) : spanOf(base, baseFile, segments)
    });
  }

  changes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { changes, before, after, unresolved };
}

export async function diffOpenApiFiles(baseFile: string, headFile: string): Promise<ContractDiff> {
  const base = path.resolve(baseFile);
  const head = path.resolve(headFile);
  return diffOpenApiContract(base, await readFile(base, "utf8"), head, await readFile(head, "utf8"));
}
