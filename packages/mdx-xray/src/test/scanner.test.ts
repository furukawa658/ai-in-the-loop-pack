import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { repairMdx, scanMdx } from "../scanner.js";

async function fixture(name: string, source: string): Promise<{ directory: string; filePath: string }> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "mdx-xray-"));
  const filePath = path.join(directory, name);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, source, "utf8");
  return { directory, filePath };
}

test("MDX-X-RAY accepts valid MDX and extracts a clean ScanResult", async () => {
  const { directory, filePath } = await fixture("valid.mdx", `---
title: Guide
---

import { Callout } from './Callout';

# Guide

<Callout>

**Important** content.

</Callout>

## Details

See [Details](#details).
`);
  try {
    await writeFile(path.join(directory, "Callout.tsx"), "export const Callout = () => null;", "utf8");
    const result = await scanMdx(filePath);
    assert.equal(result.provider, "MDX-X-RAY");
    assert.equal(result.summary.errorCount, 0);
    assert.equal(result.summary.warningCount, 0);
    assert.equal(result.targetHash.length, 64);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("MDX-001 reports compiler failures with source line numbers", async () => {
  const { directory, filePath } = await fixture("broken.mdx", `---
title: Broken
---

# Broken

<div>
  <span>Open
</div>
`);
  try {
    const result = await scanMdx(filePath);
    const anomaly = result.anomalies.find((item) => item.code === "MDX-001");
    assert.ok(anomaly);
    assert.equal(anomaly.severity, "error");
    assert.ok((anomaly.location?.line ?? 0) >= 7);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("MDX-002 offers and applies a bounded blank-line repair", async () => {
  const { directory, filePath } = await fixture("boundary.mdx", `<Callout>
**Important**
</Callout>
`);
  try {
    const before = await scanMdx(filePath, { requiredFrontmatterKeys: [], globalComponents: ["Callout"] });
    const anomaly = before.anomalies.find((item) => item.code === "MDX-002");
    assert.ok(anomaly?.suggestedPatches?.length);

    const repair = await repairMdx(filePath, { requiredFrontmatterKeys: [], globalComponents: ["Callout"] });
    assert.equal(repair.modified, true);
    assert.equal(repair.after.anomalies.some((item) => item.code === "MDX-002"), false);
    assert.match(await readFile(filePath, "utf8"), /<Callout>\n\n\*\*/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("MDX-003 ignores inline and fenced code but detects prose less-than", async () => {
  const { directory, filePath } = await fixture("characters.mdx", `Inline \`x < 10\` is safe.

\`\`\`ts
const limit = x < 10;
\`\`\`

Unsafe prose: x < 10.

Broken expression: {value
`);
  try {
    const result = await scanMdx(filePath, { requiredFrontmatterKeys: [] });
    const findings = result.anomalies.filter((item) => item.code === "MDX-003");
    assert.equal(findings.length, 2);
    assert.deepEqual(findings.map((item) => item.location?.line).sort(), [7, 9]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("MDX-004 detects misplaced and incomplete frontmatter", async () => {
  const { directory, filePath } = await fixture("frontmatter.mdx", `import Card from './Card';

---
title: Late
---
`);
  try {
    const result = await scanMdx(filePath, { requiredFrontmatterKeys: ["description"] });
    const findings = result.anomalies.filter((item) => item.code === "MDX-004");
    assert.ok(findings.some((item) => item.message.includes("must start at line 1")));
    assert.ok(findings.some((item) => item.message.includes('"description"')));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("MDX-005 detects unresolved imports and undeclared components", async () => {
  const { directory, filePath } = await fixture("imports.mdx", `import { Unused } from './Unused';
import { Missing } from './Missing';
import { Badge as StatusBadge } from './Badge';

<UnknownCard />
<StatusBadge />
`);
  try {
    await writeFile(path.join(directory, "Unused.tsx"), "export const Unused = () => null;", "utf8");
    await writeFile(path.join(directory, "Badge.tsx"), "export const Badge = () => null;", "utf8");
    const result = await scanMdx(filePath, { requiredFrontmatterKeys: [] });
    const findings = result.anomalies.filter((item) => item.code === "MDX-005");
    assert.ok(findings.some((item) => item.message.includes("Missing")));
    assert.ok(findings.some((item) => item.message.includes("UnknownCard")));
    assert.ok(findings.some((item) => item.message.includes("Unused") && item.severity === "warning"));
    assert.equal(findings.some((item) => item.message.includes("StatusBadge") || item.message.includes("Badge")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("MDX-006 detects heading jumps, broken anchors, and missing relative links", async () => {
  const { directory, filePath } = await fixture("links.mdx", `# Guide

### Too Deep

[Missing](#missing)

[File](./missing.mdx)
`);
  try {
    const result = await scanMdx(filePath, { requiredFrontmatterKeys: [] });
    const findings = result.anomalies.filter((item) => item.code === "MDX-006");
    assert.equal(findings.length, 3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("MDX-007 detects unclosed fences and suppression comments", async () => {
  const unclosed = await fixture("fence.mdx", "```ts\nconst value = 1;\n");
  const ignored = await fixture("ignored.mdx", "{/* mdx-ray-ignore MDX-007 */}\n```ts\nconst value = 1;\n");
  try {
    const failure = await scanMdx(unclosed.filePath, { requiredFrontmatterKeys: [] });
    assert.ok(failure.anomalies.some((item) => item.code === "MDX-007"));

    const suppressed = await scanMdx(ignored.filePath, { requiredFrontmatterKeys: [] });
    assert.equal(suppressed.anomalies.some((item) => item.code === "MDX-007"), false);
  } finally {
    await rm(unclosed.directory, { recursive: true, force: true });
    await rm(ignored.directory, { recursive: true, force: true });
  }
});

test("MDX-X-RAY accepts horizontal rules and multiline MDX expressions", async () => {
  const { directory, filePath } = await fixture("boundaries.mdx", `# Guide

---

Paragraph {items.map((item) => (
  item.label
))}

---
`);
  try {
    const result = await scanMdx(filePath, { requiredFrontmatterKeys: [] });
    assert.equal(result.anomalies.some((item) => item.code === "MDX-003"), false);
    assert.equal(result.anomalies.some((item) => item.code === "MDX-004"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
