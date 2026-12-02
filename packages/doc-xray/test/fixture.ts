import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export async function createFixtureMarkdown(outputPath: string): Promise<string> {
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `# Alpha\n\n### Jumped\n\n## Same {#duplicate}\n\n## Same {#duplicate}\n\n[Missing section](#missing)\n[External](https://example.test/)\n\n| A | B |\n| :--- |\n| 1 | 2 |\n\n\`\`\`text\n# Not a heading\n[also ignored](#missing)\n\`\`\`\n`, "utf8");
  return resolved;
}
