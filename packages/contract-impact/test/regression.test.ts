import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { traceContractImpact, type ImpactReport } from "../src/trace.js";

const spec = (schemas: Record<string, unknown>): string => JSON.stringify({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: {}, components: { schemas } });
const object = (properties: Record<string, unknown>): Record<string, unknown> => ({ type: "object", properties });
const string = { type: "string" };
const email = { type: "string", format: "email" };
const userZod = 'import { z } from "zod";\nexport const userSchema = z.object({ email: z.string(), name: z.string() });\n';
const before = { User: object({ email: string, name: string }) };
const after = { User: object({ email, name: string }) };

async function run(base: Record<string, unknown>, head: Record<string, unknown>, files: Record<string, string>): Promise<ImpactReport> {
  const root = await mkdtemp(path.join(tmpdir(), "contract-impact-"));
  try {
    await mkdir(path.join(root, "app"));
    await writeFile(path.join(root, "base.json"), spec(base));
    await writeFile(path.join(root, "head.json"), spec(head));
    for (const [name, content] of Object.entries(files)) await writeFile(path.join(root, "app", name), content);
    return await traceContractImpact({ base: path.join(root, "base.json"), head: path.join(root, "head.json"), project: path.join(root, "app") });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("changes that are not compared are reported instead of vanishing", async () => {
  for (const change of [
    { email: { type: "string", maxLength: 10 }, name: string },
    { email: string, name: string, tags: { type: "array", items: { type: "string", enum: ["a"] } } }
  ]) {
    const report = await run({ User: object({ email: string, name: string, ...("tags" in change ? { tags: { type: "array", items: string } } : {}) }) }, { User: object(change) }, {});
    assert.equal(report.openItems.find((item) => item.changeId === "contract")?.status, "unmatchable");
  }
});

test("schemas that cannot be read make the stage unmatchable, not absent", async () => {
  for (const source of [
    'import { z } from "zod";\nexport default z.object({ email: z.string() });\n',
    'import { z } from "zod";\nexport const schemas = { User: z.object({ email: z.string() }) };\n',
    'import { base } from "@/base";\nexport const userSchema = base.extend({ email: base });\n'
  ]) {
    const report = await run(before, after, { "a.ts": source });
    assert.equal(report.changes[0]?.zod.status, "unmatchable", source);
    assert.equal(report.changes[0]?.typescript.status, "unmatchable", source);
  }
});

test("re-exported z and barrel imports are followed", async () => {
  const report = await run(before, after, {
    "schema.ts": userZod.replace('"zod"', '"@hono/zod-openapi"')
  });
  assert.equal(report.changes[0]?.zod.status, "matched");
});

test("nested component changes reach the inlining schema and form field", async () => {
  const address = (city: unknown): Record<string, unknown> => ({
    Address: object({ city, zip: string }),
    Order: object({ name: string, address: { $ref: "#/components/schemas/Address" } })
  });
  const report = await run(address(string), address({ type: "integer" }), {
    "order.ts": 'import { z } from "zod";\nexport const orderSchema = z.object({ name: z.string(), address: z.object({ city: z.string(), zip: z.string() }) });\n',
    "form.tsx": 'export const F = () => <input type="text" {...register("address.city")} />;\n'
  });
  const change = report.changes.find((item) => item.change.id === "type:Address:city");
  assert.deepEqual(change?.zod.targets.map((item) => item.field?.name), ["address.city"]);
  assert.equal(change?.ui.status, "matched");
});

test("allOf members are compared through the composed schema", async () => {
  const schemas = (type: unknown): Record<string, unknown> => ({
    Base: object({ email: type }),
    CreateUser: { allOf: [{ $ref: "#/components/schemas/Base" }, object({ name: string })] }
  });
  const report = await run(schemas(string), schemas(email), {
    "c.ts": 'import { z } from "zod";\nexport const createUserSchema = z.object({ email: z.string(), name: z.string() });\n'
  });
  assert.equal(report.changes.find((item) => item.change.id === "type:CreateUser:email")?.zod.status, "matched");
});

test("value flows that are not followed are reported", async () => {
  const bodies = [
    "export function f({ user }: { user: User }) { return user.email; }",
    "export function f(d: unknown) { return z.array(userSchema).parse(d).map((u) => u.email); }",
    "export function f(d: unknown) { return userSchema.array().parse(d); }",
    "export function f(d: unknown) { return userSchema.parseAsync(d).then((u) => u.email); }",
    "export function f(a: User | null, b: User) { return (a ?? b).email; }",
    "export function f(p: Promise<unknown>) { return p.then(userSchema.parse); }",
    "export function f(d: unknown): Promise<unknown> { return userSchema.parseAsync(d); }"
  ];
  for (const body of bodies) {
    const report = await run(before, after, {
      "schema.ts": userZod + "export type User = z.infer<typeof userSchema>;\n",
      "use.ts": `import { z } from "zod";\nimport { userSchema, type User } from "./schema";\n${body}\n`
    });
    const stage = report.changes[0]!.typescript;
    const followed = stage.targets.some((item) => item.kind === "field" && item.span.file === "use.ts");
    assert.ok(followed || stage.unresolved.length > 0, body);
  }
});

test("dynamic controls and unread screen files prevent a no_target claim", async () => {
  for (const [name, source] of [
    ["f.tsx", "export const F = ({ k }: { k: string }) => <input {...register(k)} />;\n"],
    ["f.tsx", "export const F = () => <TextField {...formik.getFieldProps('email')} />;\n"],
    ["f.jsx", "export const F = () => <input name='email' />;\n"]
  ] as const) {
    const report = await run(before, after, { "schema.ts": userZod, [name]: source });
    assert.equal(report.changes[0]?.ui.status, "unmatchable", source);
  }
});

test("a name match with a different base type is not a candidate", async () => {
  const status = (values: string[]): Record<string, unknown> => ({ Status: { type: "string", enum: values } });
  const report = await run(status(["a"]), status(["a", "b"]), { "s.ts": 'import { z } from "zod";\nexport const statusSchema = z.boolean();\n' });
  assert.equal(report.changes[0]?.zod.status, "unmatchable");
});

test("partial field paths are followed or reported through variables and calls", async () => {
  const address = (city: unknown): Record<string, unknown> => ({ User: object({ name: string, address: object({ city }) }) });
  const schema = 'import { z } from "zod";\nexport const userSchema = z.object({ name: z.string(), address: z.object({ city: z.string() }) });\n';
  for (const body of [
    "declare function sink(value: any): void;\nconst r = userSchema.safeParse(x);\nsink(r.data);",
    "const r = userSchema.safeParse(x);\nconst u = r.data;\nexport const copy = { ...u };",
    "const u = userSchema.parse(x);\nconst a = u.address;\nexport const c = a.city;",
    "const u = userSchema.parse(x);\nconst { city } = u.address!;",
    "function pass<T>(value: T): T { return value; }\nexport const p = pass(userSchema.parse(x));"
  ]) {
    const report = await run(address(string), address({ type: "integer" }), { "s.ts": schema, "use.ts": `import { userSchema } from "./s";\ndeclare const x: unknown;\n${body}\n` });
    const stage = report.changes[0]!.typescript;
    assert.ok(stage.targets.some((item) => item.kind === "field") || stage.unresolved.length > 0, body);
  }
});

test("a typed component prop is followed without noise", async () => {
  const report = await run(before, after, {
    "s.ts": userZod + "export type User = z.infer<typeof userSchema>;\n",
    "card.tsx": 'import type { User } from "./s";\nexport function Card({ user }: { user: User }) { return <b>{user.email}</b>; }\n',
    "page.tsx": 'import { userSchema } from "./s";\nimport { Card } from "./card";\ndeclare const x: unknown;\nconst user = userSchema.parse(x);\nexport const P = () => <Card user={user} />;\n'
  });
  const stage = report.changes[0]!.typescript;
  assert.ok(stage.targets.some((item) => item.kind === "field" && item.span.file === "card.tsx"));
  assert.deepEqual(stage.unresolved, []);
});

test("names used as property keys and extra constraints are not dropped", async () => {
  const inline = (type: string): Record<string, unknown> => ({ User: object({ name: { type: "string" } }), Other: object({ title: { type } }) });
  const titled = await run(inline("string"), inline("integer"), {});
  assert.ok(titled.changes.some((item) => item.change.id === "type:Other:title"));
  const constrained = await run(
    { User: object({ name: string }) },
    { User: { ...object({ name: { type: "string", maxLength: 3 } }), required: ["name"] } },
    {}
  );
  assert.match(constrained.openItems.find((item) => item.changeId === "contract")?.reasons.join("\n") ?? "", /User\.name changed/);
});

test("shared references stay bounded", async () => {
  const levels = (type: string): Record<string, unknown> => Object.fromEntries(Array.from({ length: 22 }, (_, index) => {
    const next = { $ref: `#/components/schemas/L${index + 1}` };
    return [`L${index}`, object(index === 21 ? { leaf: { type } } : { a: next, b: next })];
  }));
  const report = await run(levels("string"), levels("integer"), {});
  assert.ok(JSON.stringify(report).length < 100_000);
  assert.match(report.openItems.find((item) => item.changeId === "contract")?.reasons.join("\n") ?? "", /too many paths/);
});

test("factories, JavaScript schemas, and array items are never a silent no_target", async () => {
  for (const files of [
    { "a.ts": 'import { object, string } from "zod";\nexport const userSchema = object({ email: string() });\n' },
    { "a.ts": 'import { createInsertSchema } from "drizzle-zod";\nexport const userSchema = createInsertSchema(users);\n' },
    { "schemas.js": 'import { z } from "zod";\nexport const userSchema = z.object({ email: z.string() });\n' },
    { "a.ts": 'import { userSchema } from "@shared/user";\nuserSchema.parse(1);\n' }
  ] as Array<Record<string, string>>) {
    const report = await run(before, after, files);
    assert.equal(report.changes[0]?.zod.status, "unmatchable", Object.values(files)[0]);
  }
  const items = (sku: unknown): Record<string, unknown> => ({ Item: object({ sku }), Order: object({ items: { type: "array", items: { $ref: "#/components/schemas/Item" } } }) });
  const report = await run(items(string), items({ type: "integer" }), { "o.ts": 'import { z } from "zod";\nexport const orderSchema = z.object({ items: z.array(z.object({ sku: z.string() })) });\n' });
  assert.equal(report.changes[0]?.zod.status, "matched");
});

test("bound spreads and partial schemas stay undecided, plain index.html does not", async () => {
  const spread = await run(before, after, { "s.ts": userZod, "f.tsx": 'const f = register("email");\nexport const F = () => <TextField {...f} />;\n' });
  assert.equal(spread.changes[0]?.ui.status, "unmatchable");
  const vite = await run(before, after, { "s.ts": userZod, "index.html": '<div id="root"></div>', "f.tsx": "export const F = () => <b />;\n" });
  assert.equal(vite.changes[0]?.ui.status, "no_target");
  const wide = (type: unknown): Record<string, unknown> => ({ User: object({ name: string, email: type, a: string, b: string, c: string }) });
  const partial = await run(wide(string), wide(email), { "s.ts": 'import { z } from "zod";\nexport const profileFormSchema = z.object({ name: z.string(), email: z.string() });\n' });
  assert.equal(partial.changes[0]?.zod.status, "unmatchable");
});

test("controlled inputs, reused item schemas, and look-alike schemas stay bounded", async () => {
  const controlled = await run(before, after, { "s.ts": userZod, "f.tsx": "export const F = () => <input value={form.email} onChange={change} />;\n" });
  assert.equal(controlled.changes[0]?.ui.status, "unmatchable");

  const nested = Array.from({ length: 30 }, (_, index) => `export const s${index + 1} = z.object({ a: z.array(s${index}), b: z.array(s${index}), c: z.array(s${index}) });`).join("\n");
  const started = Date.now();
  await run(before, after, { "s.ts": `${userZod}export const s0 = z.object({ x: z.string() });\n${nested}\n` });
  assert.ok(Date.now() - started < 10_000);

  const similar = await run(before, after, { "s.ts": userZod + "export const otherSchema = z.object({ email: z.string(), name: z.string() });\n" });
  assert.deepEqual(similar.changes[0]?.zod.targets.map((item) => item.name), ["userSchema"]);
  assert.match(similar.changes[0]?.zod.unresolved[0]?.reason ?? "", /otherSchema/);
});

test("property names that exist on Object.prototype do not crash", async () => {
  const report = await run({ User: object({ toString: string }) }, { User: object({ toString: email, constructor: string }) }, { "s.ts": 'import { z } from "zod";\nexport const userSchema = z.object({});\n' });
  assert.ok(report.changes.length > 0);
});
