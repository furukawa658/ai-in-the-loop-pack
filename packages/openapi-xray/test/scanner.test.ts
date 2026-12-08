import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { checkOpenApiContract } from "../src/contract.js";
import { scanOpenApiProject } from "../src/project.js";
import { repairOpenApi } from "../src/repair.js";
import { probeOpenApiSource } from "../src/runtime.js";
import { scanOpenApi } from "../src/scanner.js";
import { sliceOpenApiSource } from "../src/slicer.js";
import { createOpenApiSnapshot, detectOpenApiRegressions } from "../src/snapshot.js";

async function fixture(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "openapi-xray-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("accepts OpenAPI 3.1.0", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "openapi.yaml");
  await writeFile(target, "openapi: 3.1.0\ninfo: { title: API, version: 1.0.0 }\npaths: {}\n", "utf8");
  const result = await scanOpenApi(target);
  assert.equal(result.anomalies.length, 0);
});

test("reports a non-3.1 OpenAPI version as OAPI-000", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "openapi.yaml");
  await writeFile(target, "openapi: 3.0.3\ninfo: { title: API, version: 1.0.0 }\npaths: {}\n", "utf8");
  const result = await scanOpenApi(target);
  assert.ok(result.anomalies.some((item) => item.code === "OAPI-000"));
});

test("detects OAPI-001 through OAPI-012 findings in one specification", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "openapi.yaml");
  await writeFile(target, `openapi: 3.1.0
info: { title: Example, version: 1.0.0 }
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer }
  schemas:
    Account:
      type: object
      properties:
        age:
          type: integer
          example: "12"
        label:
          type: string
          minimum: 1
        name:
          type: string
          nullable: true
        requiredGhost:
          $ref: '#/components/schemas/Mising'
        self:
          $ref: '#/components/schemas/Account'
      required: [ghost]
paths:
  /accounts/{id}:
    get:
      parameters:
        - name: account
          in: query
          required: true
      responses:
        '200':
          description: ok
`, "utf8");
  const result = await scanOpenApi(target);
  const codes = new Set(result.anomalies.map((item) => item.code));
  for (let index = 1; index <= 12; index += 1) {
    if (index === 9) continue;
    const code = `OAPI-${String(index).padStart(3, "0")}`;
    assert.ok(codes.has(code), `missing ${code}: ${[...codes].join(", ")}`);
  }
});

test("bounded healing preserves YAML comments and leaves unfixable findings for review", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "openapi.yaml");
  await writeFile(target, `# keep this comment
openapi: 3.0.3
info: { title: Example, version: 1.0.0 }
components:
  schemas:
    User:
      type: string
      nullable: true
paths:
  /users/{id}:
    get:
      responses:
        default: { description: Error }
`, "utf8");
  const result = await repairOpenApi(target);
  const healed = await readFile(target, "utf8");
  assert.equal(result.rolledBack, false);
  assert.match(healed, /^# keep this comment/m);
  assert.match(healed, /^openapi: 3\.1\.0/m);
  assert.match(healed, /type: \[string, 'null'\]/);
  assert.doesNotMatch(healed, /nullable: true/);
  assert.doesNotMatch(result.after.anomalies.map((item) => item.code).join(","), /OAPI-000|OAPI-001|OAPI-004/);
  assert.equal(result.after.anomalies.filter((item) => item.code === "OAPI-006").length, 1);
});

test("resolves split references and reports missing pointers and cross-file cycles", async (t) => {
  const root = await fixture(t);
  const schemas = path.join(root, "schemas");
  await mkdir(schemas);
  const entry = path.join(root, "openapi.yaml");
  await writeFile(entry, `openapi: 3.1.0
info: { title: Split, version: 1.0.0 }
paths: {}
components:
  schemas:
    User:
      $ref: './schemas/user.yaml#/User'
    Missing:
      $ref: './schemas/user.yaml#/Missing'
`, "utf8");
  await writeFile(path.join(schemas, "user.yaml"), `User:
  type: object
  properties:
    account:
      $ref: './account.yaml#/Account'
`, "utf8");
  await writeFile(path.join(schemas, "account.yaml"), `Account:
  type: object
  properties:
    user:
      $ref: './user.yaml#/User'
`, "utf8");
  const result = await scanOpenApiProject(entry);
  assert.equal(result.scannedFiles.length, 3);
  const oapi013 = result.anomalies.filter((item) => item.code === "OAPI-013");
  assert.ok(oapi013.some((item) => item.message.includes('JSON Pointer')));
  assert.ok(oapi013.some((item) => item.message.includes('circular')));
  assert.equal(result.anomalies.filter((item) => item.code === "OAPI-000" && item.evidence.file !== entry).length, 0);
});

test("detects route and DTO contract drift against C# implementation code", async (t) => {
  const root = await fixture(t);
  const spec = path.join(root, "openapi.yaml");
  const source = path.join(root, "src");
  await mkdir(source);
  await writeFile(spec, `openapi: 3.1.0
info: { title: Contract, version: 1.0.0 }
paths:
  /api/users/{userId}:
    get:
      operationId: getUser
      responses:
        default: { description: Error }
components:
  schemas:
    UserDto:
      type: object
      required: [id, email]
      properties:
        id: { type: integer }
        email: { type: string }
        name: { type: [string, 'null'] }
`, "utf8");
  await writeFile(path.join(source, "Program.cs"), `
public record UserDto(int Id, string? Name);
var app = WebApplication.Create();
app.MapGet("/api/users/{id}", () => new UserDto(1, null));
app.MapGet("/api/internal", () => Results.Ok());
`, "utf8");
  const issues = await checkOpenApiContract(spec, source);
  assert.ok(issues.some((item) => item.code === "OAPI-014" && item.message.includes("parameter names differ")));
  assert.ok(issues.some((item) => item.code === "OAPI-014" && item.message.includes("missing from the OpenAPI")));
  assert.ok(issues.some((item) => item.code === "OAPI-015" && item.message.includes("UserDto.email")));
});

test("detects breaking snapshots and slices only transitively required schemas", () => {
  const previousSource = `openapi: 3.1.0
info: { title: Previous, version: 1.0.0 }
paths:
  /orders:
    get:
      operationId: listOrders
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Order' }
  /admin:
    get:
      operationId: listAdmin
      responses:
        default: { description: Error }
components:
  schemas:
    Order:
      type: object
      required: [id]
      properties:
        id: { type: integer }
        address: { $ref: '#/components/schemas/Address' }
    Address: { type: object, properties: { street: { type: string } } }
    Other: { type: object, properties: { value: { type: string } } }
`;
  const nextSource = previousSource.replace("  /admin:\n", "  /removed-admin:\n").replace("        id: { type: integer }\n", "");
  const regressions = detectOpenApiRegressions("openapi.yaml", createOpenApiSnapshot(previousSource), createOpenApiSnapshot(nextSource));
  assert.ok(regressions.some((item) => item.code === "OAPI-009" && item.message.includes("/admin")));
  const sliced = sliceOpenApiSource("openapi.yaml", previousSource, ["/orders"]);
  assert.deepEqual(sliced.includedPaths, ["/orders"]);
  assert.deepEqual(sliced.includedComponents.schemas, ["Order", "Address"]);
  assert.doesNotMatch(sliced.yaml, /\/admin:|Other:/);
});

test("runtime probe is GET-only by default and validates loopback response contracts", async (t) => {
  const server = createServer((request, response) => {
    if (request.url === "/large") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "x".repeat(256) }));
      return;
    }
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ message: "failed" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const source = `openapi: 3.1.0
info: { title: Probe, version: 1.0.0 }
paths:
  /health:
    get:
      operationId: health
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
                required: [status]
                properties:
                  status: { type: string }
    post:
      operationId: postHealth
      responses:
        default: { description: Result }
  /large:
    get:
      operationId: large
      responses:
        '200':
          description: Large
          content:
            application/json:
              schema:
                type: object
                properties:
                  status: { type: string }
`;
  const report = await probeOpenApiSource("openapi.yaml", source, `http://127.0.0.1:${address.port}`, { timeoutMs: 1000, maxResponseBytes: 64 });
  assert.equal(report.results.length, 2);
  assert.equal(report.results[0]?.endpoint, "GET /health");
  assert.ok(report.issues.some((item) => item.code === "OAPI-016" && item.message.includes("HTTP 500")));
  assert.ok(report.issues.some((item) => item.code === "OAPI-016" && item.message.includes("exceeds the 64-byte limit")));
  await assert.rejects(() => probeOpenApiSource("openapi.yaml", source, "https://example.com"), /restricted to localhost/);
});
