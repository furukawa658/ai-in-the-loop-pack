import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { traceContractImpact, type ChangeImpact } from "../src/trace.js";

// Compiled to dist-ts/contract-impact/test, so fixtures are read from the source tree.
const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures");
const at = (name: string): string => path.join(fixtures, name);

const report = await traceContractImpact({ base: at("base.yaml"), head: at("head.yaml"), project: at("app"), html: [at("page.html")], uiScan: at("ui-scan.json") });

function impact(id: string): ChangeImpact {
  const found = report.changes.find((item) => item.change.id === id);
  assert.ok(found, `missing change ${id}: ${report.changes.map((item) => item.change.id).join(", ")}`);
  return found;
}

test("lists added, removed, type, required, nullable, and enum changes with head or base spans", () => {
  for (const id of ["property_added:User:email", "property_removed:User:legacyCode", "type:User:age", "nullable:User:nickname", "enum:User:status", "enum:Status", "schema_added:Audit", "type:Category:title"]) impact(id);
  assert.ok(impact("property_removed:User:legacyCode").change.span.file.endsWith("base.yaml"));
  assert.ok(impact("type:User:age").change.span.line > 1);
  assert.equal(impact("type:Category:title").change.recursive, true);
});

test("changes outside components.schemas are unmatchable, not dropped", () => {
  const item = report.openItems.find((entry) => entry.changeId === "contract");
  assert.equal(item?.status, "unmatchable");
});

test("matches Zod by structure and reports a missing field instead of claiming it is fixed", () => {
  const zod = impact("property_added:User:email").zod;
  assert.equal(zod.status, "matched");
  assert.deepEqual(zod.targets.map((target) => [target.name, target.certainty, target.field?.present]), [["userSchema", "confirmed", false]]);
  assert.equal(impact("enum:Status").zod.targets[0]?.name, "statusSchema");
});

test("separates no target from unmatchable", () => {
  const audit = impact("schema_added:Audit");
  assert.equal(audit.zod.status, "no_target");
  assert.equal(audit.typescript.status, "no_target");
  assert.equal(audit.ui.status, "unmatchable");
});

test("traces direct and indirect usage through a re-export and inferred type", () => {
  const usages = impact("type:User:age").typescript.targets;
  assert.ok(usages.some((item) => item.kind === "parse" && item.directness === "direct" && item.span.file === "src/usage.ts"));
  assert.ok(usages.some((item) => item.kind === "infer" && item.span.file === "src/schemas.ts"));
  const fields = usages.filter((item) => item.kind === "field").map((item) => item.text);
  assert.ok(fields.some((line) => line.includes("return user.age")), fields.join("\n"));
  assert.ok(fields.some((line) => line.includes("result.data.age")), fields.join("\n"));
  assert.ok(impact("nullable:User:nickname").typescript.targets.some((item) => item.kind === "field" && item.directness === "indirect"));
});

test("reports dynamic lookups instead of treating them as resolved", () => {
  const reasons = impact("type:User:age").typescript.unresolved.map((item) => item.reason).join("\n");
  assert.match(reasons, /dynamic property access/);
  assert.match(reasons, /container/);
});

test("maps fields to controls with type, required, choice, and screen evidence", () => {
  const age = impact("type:User:age").ui.targets;
  const jsx = age.find((item) => item.file === "src/UserForm.tsx");
  assert.equal(jsx?.link, "schema_usage_file");
  assert.equal(jsx?.checks.inputType.matches, false);
  const html = age.find((item) => item.file.endsWith("page.html"));
  assert.equal(html?.link, "name_only");
  assert.equal(html?.disabled, true);
  assert.equal(html?.requiredIndicator, true);
  assert.equal(html?.screen.state, "not_observed");

  assert.deepEqual(impact("enum:User:status").ui.targets[0]?.checks.options, { missing: ["suspended"], extra: [] });
  assert.equal(impact("property_removed:User:legacyCode").ui.targets[0]?.hidden, true);
  const nickname = impact("nullable:User:nickname").ui.targets[0];
  assert.equal(nickname?.screen.state, "observed");
  assert.deepEqual(nickname?.checks.errorAssociation, ["aria-describedby"]);
  assert.match(impact("type:User:age").ui.unresolved.map((item) => item.reason).join("\n"), /computed at runtime/);
});

test("assigns accessibility finding IDs only to rendered HTML controls", () => {
  const email = impact("property_added:User:email").a11y;
  assert.equal(email.status, "matched");
  assert.ok(email.targets.some((item) => item.code === "A11Y-AXE-label" && item.findingId.length > 0));
  const status = impact("enum:User:status").a11y;
  assert.equal(status.status, "unmatchable");
  assert.ok(report.boundaries.some((item) => item.includes("WCAG")));
});

test("identifies aliases, recursion, and circular references", () => {
  assert.deepEqual(impact("type:User:age").change.aliases, ["UserRef"]);
  assert.ok(!report.changes.some((item) => item.change.schema === "UserRef"));
  assert.equal(impact("type:Category:title").zod.targets[0]?.name, "categorySchema");
  const contract = report.openItems.find((entry) => entry.changeId === "contract");
  assert.match(contract?.reasons.join("\n") ?? "", /LoopA: circular \$ref/);
});

test("records a schema passed to a wrapper without claiming to follow it", () => {
  const stage = impact("type:User:age").typescript;
  assert.ok(stage.targets.some((item) => item.kind === "wrapper" && item.span.file === "src/UserForm.tsx"));
  assert.match(stage.unresolved.map((item) => item.reason).join("\n"), /passed to a function/);
});

test("without a UI scan every control stays unverified", async () => {
  const result = await traceContractImpact({ base: at("base.yaml"), head: at("head.yaml"), project: at("app") });
  const targets = result.changes.flatMap((item) => item.ui.targets);
  assert.ok(targets.length > 0);
  assert.ok(targets.every((item) => item.screen.state === "unverified" && item.certainty === "candidate"));
});
