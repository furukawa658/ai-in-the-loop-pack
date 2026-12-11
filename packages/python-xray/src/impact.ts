import { collectPythonFiles, parsePythonModule } from "./parser.js";

export interface PythonImpactInput {
  rootDir: string;
  symbol: string;
  filePath?: string;
  maxDepth?: number;
}

export interface PythonImpactLocation {
  file: string;
  line: number;
  caller: string;
  depth: number;
}

export interface PythonImpactResult {
  target: {
    symbol: string;
    definitions: Array<{ file: string; line: number; signature: string }>;
  };
  callers: PythonImpactLocation[];
  relatedTests: string[];
  compactText: string;
}

function testFile(file: string): boolean {
  const base = file.split("/").at(-1) ?? "";
  return file.includes("/tests/") || file.startsWith("tests/") || base.startsWith("test_") || base.endsWith("_test.py");
}

function compactImpact(result: PythonImpactResult): string {
  const output = [`# PY-IMPACT | symbol=${result.target.symbol}`, "## DEFINITIONS"];
  for (const definition of result.target.definitions) output.push(`  - ${definition.file}:L${definition.line} -> ${definition.signature}`);
  output.push(`## CALLERS (${result.callers.length})`);
  for (const caller of result.callers) output.push(`  - [d${caller.depth}] ${caller.file}:L${caller.line} in ${caller.caller}`);
  output.push(`## VERIFY_TESTS (${result.relatedTests.length})`);
  if (result.relatedTests.length === 0) output.push("  ! No matching test file found. Create or inspect a focused pytest target.");
  else output.push(`  pytest ${result.relatedTests.join(" ")}`);
  return output.join("\n");
}

export async function runPythonImpact(input: PythonImpactInput): Promise<PythonImpactResult> {
  const files = await collectPythonFiles(input.rootDir);
  const modules = await Promise.all(files.map((file) => parsePythonModule(input.rootDir, file)));
  const shortName = input.symbol.split(".").at(-1) ?? input.symbol;
  const definitions = modules.flatMap((module) => {
    if (input.filePath && !module.relPath.endsWith(input.filePath.replace(/\\/g, "/"))) return [];
    return module.symbols
      .filter((symbol) => symbol.name === input.symbol || symbol.name.endsWith(`.${shortName}`))
      .map((symbol) => ({ file: module.relPath, line: symbol.line, signature: symbol.signature }));
  });

  const callers: PythonImpactLocation[] = [];
  const visited = new Set<string>([input.symbol, shortName]);
  let frontier = new Set<string>([input.symbol, shortName]);
  for (let depth = 1; depth <= (input.maxDepth ?? 2); depth += 1) {
    const next = new Set<string>();
    for (const module of modules) {
      for (const call of module.calls) {
        const calleeShort = call.name.split(".").at(-1) ?? call.name;
        if (!frontier.has(call.name) && !frontier.has(calleeShort)) continue;
        callers.push({ file: module.relPath, line: call.line, caller: call.caller, depth });
        if (call.caller === "<module>") continue;
        const callerShort = call.caller.split(".").at(-1) ?? call.caller;
        if (!visited.has(callerShort)) {
          visited.add(callerShort);
          visited.add(call.caller);
          next.add(callerShort);
          next.add(call.caller);
        }
      }
    }
    if (next.size === 0) break;
    frontier = next;
  }

  const relatedTests = new Set(callers.filter((caller) => testFile(caller.file)).map((caller) => caller.file));
  for (const definition of definitions) {
    const stem = definition.file.split("/").at(-1)?.replace(/\.py$/, "") ?? "";
    for (const module of modules) {
      if (testFile(module.relPath) && (module.relPath.endsWith(`test_${stem}.py`) || module.relPath.endsWith(`${stem}_test.py`))) {
        relatedTests.add(module.relPath);
      }
    }
  }
  const result: PythonImpactResult = {
    target: { symbol: input.symbol, definitions },
    callers,
    relatedTests: [...relatedTests].sort(),
    compactText: ""
  };
  result.compactText = compactImpact(result);
  return result;
}
