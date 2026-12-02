import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export async function createFixtureWorkflow(outputPath: string): Promise<string> {
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `name: CI\npermissions: write-all\non: [push]\njobs:\n  build:\n    needs: [missing, test]\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [22, 24]\n    environment: production\n    outputs:\n      artifact: \${{ steps.pack.outputs.path }}\n    steps:\n      - uses: actions/checkout@v4\n      - id: pack\n        uses: ./.github/actions/pack\n      - uses: actions/cache@v4\n        with:\n          path: ~/.cache/app\n  test:\n    needs: build\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - uses: owner/repo@main\n      - run: echo done\n`, "utf8");
  return resolved;
}
