import { describe, expect, test } from "vitest";
import { scanZodSource } from "../src/analyzer";
import { applyZodFixes, compileZodForLlmProvider, fuzzZodSchemas, previewZodAsJsonSchema, sliceZodSchema } from "../src/tools";

const source = String.raw`
import { z } from "zod";

export interface CreateEventTool {
  id: number;
}

export const CreateEventToolSchema = z.object({
  id: z.number().int().min(10).max(5),
  startsAt: z.date(),
  note: z.string().optional().default("x"),
  answer: z.string(),
  reasoning: z.string(),
});

export const PayloadSchema = z.object({
  nickname: z.string().optional(),
});

export const CategorySchema = z.lazy(() => z.object({
  children: z.array(CategorySchema),
}));

export const EnabledSchema = z.coerce.boolean();

for (const item of items) {
  CreateEventToolSchema.parse(item);
}
`;

describe("ZOD-X-RAY analyzer", () => {
  test("ZOD-001 through ZOD-011 are deterministic and duplicate-free", () => {
    const first = scanZodSource("src/events.ts", source);
    const second = scanZodSource("src/events.ts", source);
    expect(first).toEqual(second);
    expect([...new Set(first.map((diagnostic) => diagnostic.code))].sort()).toEqual([
      "ZOD-001",
      "ZOD-002",
      "ZOD-003",
      "ZOD-004",
      "ZOD-005",
      "ZOD-006",
      "ZOD-007",
      "ZOD-008",
      "ZOD-009",
      "ZOD-010",
      "ZOD-011",
    ]);
    expect(first.every((diagnostic) => diagnostic.start >= 0 && diagnostic.end > diagnostic.start)).toBe(true);
  });

  test("non-Zod methods and unrelated identifiers are ignored", () => {
    const diagnostics = scanZodSource("src/unrelated.ts", `
const helper = { object: () => ({ strict: () => "" }) };
helper.object({ value: "x" });
const unrelated = zodLike.string().optional();
`);
    expect(diagnostics).toEqual([]);
    const withZodImport = scanZodSource("src/unrelated.ts", `
import { z } from "zod";
for (const item of items) validator.parse(item);
`);
    expect(withZodImport).toEqual([]);
  });

  test("top-level object policy is not inferred from nested strict chains and aliases are supported", () => {
    const diagnostics = scanZodSource("src/nested.ts", `
import { z as schema } from "zod";
const InputSchema = schema.object({ nested: schema.object({ value: schema.string() }).strict(), at: schema.date() });
`);
    expect(diagnostics.filter((item) => item.code === "ZOD-002")).toHaveLength(1);
    expect(diagnostics.some((item) => item.code === "ZOD-001")).toBe(true);
    const preview = previewZodAsJsonSchema("src/nested.ts", `
import { z as schema } from "zod";
const InputSchema = schema.object({ count: schema.number().min(2) }).strict();
`, "InputSchema");
    expect(preview.schemas[0].schema.properties.count).toMatchObject({ type: "number", minimum: 2 });
    expect(previewZodAsJsonSchema("src/plain.ts", `const InputSchema = z.object({ value: z.string() });`, "InputSchema").schemas).toEqual([]);
  });

  test("tools share one schema model for fixes, previews, fuzzing, compilation, and slices", () => {
    const fixture = `
import { z } from "zod";
const LimitsSchema = z.object({ count: z.coerce.number().min(2).max(4), label: z.string().length(1), sentAt: z.string().datetime() }).strict();
export const SearchToolInputSchema = LimitsSchema.extend({ note: z.string().optional() });
`;
    const preview = previewZodAsJsonSchema("src/tool.ts", fixture, "SearchToolInputSchema");
    expect(preview.schemas[0].schema.properties.count).toMatchObject({ type: "number", minimum: 2, maximum: 4 });
    expect(preview.schemas[0].schema.properties.label).toMatchObject({ type: "string", minLength: 1, maxLength: 1 });
    expect(preview.schemas[0].schema.properties.sentAt).toMatchObject({ type: "string", format: "date-time" });
    expect(preview.schemas[0].schema.required).toEqual(["count", "label", "sentAt"]);

    const fuzz = fuzzZodSchemas("src/tool.ts", fixture, "SearchToolInputSchema");
    expect(fuzz.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "count", value: 1, category: "boundary" }),
      expect.objectContaining({ field: "count", value: 2, category: "boundary" }),
    ]));

    const compiled = compileZodForLlmProvider("src/tool.ts", fixture, "SearchToolInputSchema", "openai");
    expect(compiled.schema.additionalProperties).toBe(false);
    expect(compiled.schema.required).toEqual(expect.arrayContaining(["note"]));
    expect(compiled.schema.properties.note.type).toEqual(["string", "null"]);

    const slice = sliceZodSchema("src/tool.ts", fixture, "SearchToolInputSchema");
    expect(slice.dependencies).toEqual(expect.arrayContaining(["LimitsSchema"]));

    const healed = applyZodFixes("src/tool.ts", fixture);
    expect(healed.source).toContain(".nullable()");
    expect(healed.appliedFixes).toBeGreaterThan(0);
  });
});
