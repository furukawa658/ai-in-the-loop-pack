import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const bundling = {
  name: "a11y-xray-bundling",
  setup(context) {
    // The engine is injected into pages as text, so it is inlined instead of executed by the bundle.
    context.onResolve({ filter: /^axe-core$/ }, () => ({ path: "axe-core", namespace: "axe-source" }));
    context.onLoad({ filter: /.*/, namespace: "axe-source" }, () => ({
      contents: `export default { source: ${JSON.stringify(readFileSync(require.resolve("axe-core/axe.min.js"), "utf8"))} };`,
      loader: "js"
    }));
    // jsdom locates these two files relative to its own sources, which do not exist next to a bundle.
    const patch = (filter, pattern, replacement) => context.onLoad({ filter }, (args) => {
      const original = readFileSync(args.path, "utf8");
      if (!pattern.test(original)) throw new Error(`jsdom changed; update the bundle patch for ${args.path}`);
      return { contents: original.replace(pattern, () => replacement), loader: "js" };
    });
    patch(/XMLHttpRequest-impl\.js$/, /require\.resolve\s*\?\s*require\.resolve\("\.\/xhr-sync-worker\.js"\)\s*:\s*null/, "null");
    const stylesheet = path.join(path.dirname(require.resolve("jsdom/package.json")), "lib", "jsdom", "browser", "default-stylesheet.css");
    patch(/helpers[\\/]style-rules\.js$/, /fs\.readFileSync\([\s\S]*?\);/, `${JSON.stringify(readFileSync(stylesheet, "utf8"))};`);
  }
};

// tsconfig "strict" would mark the whole bundle "use strict", which breaks jsdom's sloppy-mode style code.
const common = { absWorkingDir: root, tsconfigRaw: {}, bundle: true, minify: true, platform: "node", target: "node22", format: "cjs", sourcemap: false, logLevel: "info", metafile: true, plugins: [bundling] };
const results = await Promise.all([
  build({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.cjs", external: ["vscode", "canvas"] }),
  build({ ...common, entryPoints: ["src/cli.ts"], outfile: "dist/cli.cjs", external: ["canvas"], banner: { js: "#!/usr/bin/env node" } }),
  build({ ...common, entryPoints: ["src/mcp.ts"], outfile: "dist/mcp.cjs", external: ["canvas"] })
]);

const packages = new Set([path.dirname(require.resolve("axe-core/package.json"))]);
for (const result of results) {
  for (const output of Object.values(result.metafile.outputs)) {
    for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
      const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
      if (match && bytesInOutput > 0) packages.add(path.resolve(root, match[1]));
    }
  }
}
const notices = [...packages].sort().flatMap((directory) => {
  const manifestPath = path.join(directory, "package.json");
  if (!existsSync(manifestPath)) return [];
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.name?.startsWith("@ai-in-the-loop/")) return [];
  const texts = readdirSync(directory)
    .filter((file) => /^(?:licen[cs]e|notice|copying)/i.test(file))
    .map((file) => readFileSync(path.join(directory, file), "utf8").trim());
  return [`## ${manifest.name} ${manifest.version} (${manifest.license ?? "see package"})\n\n${texts.join("\n\n")}`];
});
writeFileSync(path.join(root, "dist", "THIRD_PARTY_NOTICES.txt"), `${[...new Set(notices)].join("\n\n")}\n`);
