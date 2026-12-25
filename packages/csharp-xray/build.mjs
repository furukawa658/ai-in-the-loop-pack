import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { build } from "esbuild";

const execFileAsync = promisify(execFile);
const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: false,
  logLevel: "info"
};

await execFileAsync("dotnet", [
  "publish",
  "dotnet/CSharpXray.Roslyn/CSharpXray.Roslyn.csproj",
  "-c", "Release",
  "-o", "dist/roslyn",
  "--nologo"
], { cwd: new URL(".", import.meta.url), stdio: "inherit" });

await Promise.all([
  build({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.cjs", external: ["vscode"] }),
  build({ ...common, entryPoints: ["src/cli.ts"], outfile: "dist/cli.cjs", banner: { js: "#!/usr/bin/env node" } }),
  build({ ...common, entryPoints: ["src/mcp.ts"], outfile: "dist/mcp.cjs" })
]);
