import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { verifyCsharpChange } from "../src/change.js";
import { scanCsharpProject } from "../src/project.js";
import { repairCsharp } from "../src/repair.js";
import { resolvedPathKey } from "../src/roslyn.js";
import { toSarif } from "../src/sarif.js";
import { CSHARP_RULES, scanCsharp, scanCsharpContent } from "../src/scanner.js";
import { inspectCsharpStructureContent } from "../src/structure.js";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
process.env.CSHARP_XRAY_ROSLYN_REQUIRED = "1";

function codes(source: string, file = "Sample.cs"): Set<string> {
  return new Set(scanCsharpContent(file, source).map((item) => item.code));
}

const singleFileCases: Array<[string, string, string?]> = [
  ["CS-001", "public class A { public string Get() { return _service.GetAsync().Result; } }"],
  ["CS-002", "public class A { public void Get() { var x = db.Orders.ToList().Where(x => x.Id > 1); } }"],
  ["CS-003", "builder.Services.AddSingleton<ICache>(sp => new Cache(sp.GetRequiredService<AppDbContext>()));"],
  ["CS-004", "public class A { public HttpClient Client() { return new HttpClient(); } }"],
  ["CS-005", "public class A { Task M() => db.Users.FromSqlRaw($\"SELECT * FROM Users WHERE Name = {name}\").ToListAsync(); }"],
  ["CS-006", "public class A { public void M() { var connection = new SqlConnection(_value); } }"],
  ["CS-007", "public class A { async Task M(CancellationToken ct) { await db.Orders.ToListAsync(); } }"],
  ["CS-008", "#pragma warning disable CS8618\npublic class A { public string Name { get; set; } }"],
  ["CS-009", "public class A { public decimal Amount { get; set; } }"],
  ["CS-010", "app.MapGet(\"/orders\", (AppDbContext db) => db.Orders.Where(x => x.Active).ToListAsync());"],
  ["CS-011", "public class A { public async Task M(CancellationToken ct) { await db.SaveChangesAsync(ct); await db.SaveChangesAsync(ct); } }"],
  ["CS-012", "public class A { public async Task M(CancellationToken ct) { return await db.Orders.FindAsync(id, ct); } }"],
  ["CS-013", "app.MapGet(\"/search\", (OrderSearchRequest request) => Results.Ok(request));"],
  ["CS-014", "app.MapPost(\"/orders\", (OrderRequest request) => Results.Ok(request));"],
  ["CS-015", "public class A { public IResult M(Exception ex) { return Results.BadRequest(ex.ToString()); } }"],
  ["CS-016", "public class A { public async Task M(string data, CancellationToken ct) { await File.WriteAllTextAsync(\"export.csv\", data, ct); } }"],
  ["CS-017", "public class A { private static Dictionary<string, object> Cache = new(); }"],
  ["CS-018", "builder.WebHost.UseKestrel(options => options.ListenAnyIP(5000));"]
];

test("Roslyn path identity is stable across Windows casing and short paths", () => {
  const first = path.resolve("Sample.cs");
  const second = first.replace(/sample\.cs$/i, process.platform === "win32" ? "SAMPLE.CS" : "Sample.cs");
  assert.equal(resolvedPathKey(first), resolvedPathKey(second));
  assert.equal(resolvedPathKey(os.tmpdir()), resolvedPathKey(path.resolve(os.tmpdir())));
});

test("Gemini sample's comments and strings do not create false positives", () => {
  const source = `
    public class Safe
    {
      // var task = service.GetAsync().Result;
      /* File.WriteAllText("export.csv", value); */
      private const string Example = "db.Orders.FindAsync(id, ct).Result";
    }
  `;
  assert.deepEqual([...codes(source)], []);
});

test("CS-001 through CS-018 detect every single-file sample", () => {
  for (const [expected, source, file] of singleFileCases) {
    assert.ok(codes(source, file ?? "Sample.cs").has(expected), `${expected} was not detected`);
  }
  assert.ok(codes("<Project><PropertyGroup><Nullable>disable</Nullable></PropertyGroup></Project>", "App.csproj").has("CS-008"));
  assert.ok(codes("<system.webServer><aspNetCore processPath=\"dotnet\" /></system.webServer>", "web.config").has("CS-018"));
});

test("safe repair composes edits and promotes a Minimal API lambda to async", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-repair-"));
  try {
    const file = path.join(directory, "ExportEndpoints.cs");
    await writeFile(file, `
app.MapPost("/orders/export", (int orderId, AppDbContext db, CancellationToken ct) =>
{
    var order = db.Orders.FindAsync(orderId, ct).Result;
    var connection = new SqlConnection(connectionString);
    File.WriteAllText("export.csv", order.ToString());
    return Results.Ok(order);
});
`, "utf8");
    const result = await repairCsharp(file);
    const afterSource = await (await import("node:fs/promises")).readFile(file, "utf8");
    assert.equal(result.modified, true, JSON.stringify({ guard: result.guard, anomalies: result.before.anomalies.map((item) => item.code) }));
    assert.match(afterSource, /async \(int orderId/);
    assert.match(afterSource, /FindAsync\(new object\?\[\] \{ orderId \}, ct\)/);
    assert.match(afterSource, /using var connection = new SqlConnection/);
    assert.match(afterSource, /File\.WriteAllText\("export\.csv"/);
    assert.doesNotMatch(afterSource, /\}\)\.RequireAuthorization\(\);/);
    assert.ok(result.after.anomalies.some((item) => item.code === "CS-014" && !item.suggestedPatches));
    assert.ok(result.after.anomalies.some((item) => item.code === "CS-016" && !item.suggestedPatches));
    assert.equal(result.after.anomalies.filter((item) => item.suggestedPatches?.length).length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("ordinary method repair promotes a sync-over-async method", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-method-"));
  try {
    const file = path.join(directory, "Service.cs");
    await writeFile(file, "public class A { string Get() { return service.GetAsync().Result; } }", "utf8");
    const result = await repairCsharp(file);
    const after = await (await import("node:fs/promises")).readFile(file, "utf8");
    assert.equal(result.modified, true, JSON.stringify(result.guard));
    assert.match(after, /async Task<string> Get\(\)/);
    assert.match(after, /return await service\.GetAsync\(\)/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CS-001 does not rewrite Result on a non-Task-like value", () => {
  const source = "public class A { string Validate(Outcome outcome) { return outcome.Validate().Result; } }";
  assert.equal(codes(source).has("CS-001"), false);
});

test("Roslyn reports each Task wait form exactly once", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-waits-"));
  try {
    const file = path.join(directory, "Waits.cs");
    await writeFile(file, `
using System.Threading.Tasks;
public sealed class A
{
  private Task<string> Work() => Task.FromResult("ok");
  async Task M()
  {
    var one = Work().Result;
    Work().Wait();
    var three = Work().GetAwaiter().GetResult();
    await Task.Yield();
  }
}
`, "utf8");
    const result = await scanCsharp(file);
    assert.equal(result.anomalies.filter((item) => item.code === "CS-001").length, 3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("public synchronous API signatures are not auto-promoted", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-public-api-"));
  try {
    const file = path.join(directory, "Service.cs");
    const source = "public class A { public string Get() { return service.GetAsync().Result; } }";
    await writeFile(file, source, "utf8");
    const result = await repairCsharp(file);
    assert.equal(result.modified, false);
    assert.equal(await (await import("node:fs/promises")).readFile(file, "utf8"), source);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("repair fails closed when project compilation is unavailable", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-compile-guard-"));
  try {
    const file = path.join(directory, "Service.cs");
    const source = "public class A { string Get() { return service.GetAsync().Result; } }";
    await writeFile(file, source, "utf8");
    await writeFile(path.join(directory, "App.csproj"), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>', "utf8");
    const result = await repairCsharp(file);
    assert.equal(result.modified, false);
    assert.equal(result.guard.allowed, false);
    assert.match(result.guard.violations.join(" "), /Compiler verification was unavailable/);
    assert.equal(await (await import("node:fs/promises")).readFile(file, "utf8"), source);
    await assert.rejects(
      execFileAsync(process.execPath, [path.join(packageRoot, "dist", "cli.cjs"), "repair", file]),
      (error: unknown) => {
        const failed = error as NodeJS.ErrnoException & { stdout?: string };
        assert.equal(failed.code, 1);
        assert.match(failed.stdout ?? "", /"allowed": false/);
        return true;
      }
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("await using is not reported as an undisposed resource", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-await-using-"));
  try {
    const file = path.join(directory, "Reader.cs");
    await writeFile(file, "public class A { public async Task M(string path) { await using (var stream = new FileStream(path, FileMode.Open)) { } } }", "utf8");
    const result = await repairCsharp(file);
    assert.equal(result.before.anomalies.some((item) => item.code === "CS-006"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CS-006 does not dispose a stream whose ownership is returned", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-ownership-"));
  try {
    const file = path.join(directory, "StreamFactory.cs");
    const source = "public class A { MemoryStream Create() { var stream = new MemoryStream(); return stream; } }";
    await writeFile(file, source, "utf8");
    const result = await repairCsharp(file);
    const after = await (await import("node:fs/promises")).readFile(file, "utf8");
    assert.equal(result.modified, false);
    assert.equal(after, source);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("structure snapshot exposes authorization, DbContext, DI, and mutable state", () => {
  const snapshot = inspectCsharpStructureContent("Sample.cs", `
    builder.Services.AddScoped<IOrderService, OrderService>();
    public class AppDbContext : DbContext { public DbSet<Order> Orders { get; set; } }
    public class Order { public decimal Amount { get; set; } }
    public class State { private static List<string> Cache = new(); }
    app.MapGet("/orders", (AppDbContext db) => db.Orders.AsNoTracking().ToListAsync()).RequireAuthorization();
  `);
  assert.equal(snapshot.structure.endpoints[0]?.requiresAuth, true);
  assert.equal(snapshot.structure.endpoints[0]?.usesAsNoTracking, true);
  assert.equal(snapshot.structure.dbContexts[0]?.dbSets[0], "Orders<Order>");
  assert.equal(snapshot.structure.diRegistrations[0]?.service, "IOrderService");
  assert.deepEqual(snapshot.structure.staticMutableFields, ["List Cache"]);
});

test("project scan detects CS-019, CS-020, and CS-021 across files", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-project-"));
  try {
    await mkdir(path.join(directory, "Services"), { recursive: true });
    await mkdir(path.join(directory, "obj"), { recursive: true });
    await writeFile(path.join(directory, "Program.cs"), `
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddDbContext<AppDbContext>();
builder.Services.AddSingleton<IReportService, ReportService>();
builder.Services.AddScoped<IServiceA, ServiceA>();
builder.Services.AddScoped<IServiceB, ServiceB>();
builder.Services.AddScoped<MissingService>();
app.MapPost("/ship", (IShippingService shipping) => Results.Ok());
`, "utf8");
    await writeFile(path.join(directory, "Services", "ReportService.cs"), "public class ReportService(AppDbContext db) : IReportService { }", "utf8");
    await writeFile(path.join(directory, "Services", "Cycle.cs"), `
public class ServiceA(IServiceB serviceB) : IServiceA { }
public class ServiceB(IServiceA serviceA) : IServiceB { }
public class MissingService(IUnregisteredGateway gateway) { }
`, "utf8");
    await writeFile(path.join(directory, "obj", "Generated.cs"), "public class Generated { string A() => value.Result; }", "utf8");
    const result = await scanCsharpProject(directory);
    const found = new Set(result.scan.anomalies.map((item) => item.code));
    assert.ok(found.has("CS-019"));
    assert.ok(found.has("CS-020"));
    assert.ok(found.has("CS-021"));
    assert.ok(result.scan.anomalies.every((item) => item.unitIndex >= 0 && item.unitIndex < result.scan.units.length));
    assert.ok((result.scan.anomalies.find((item) => item.code === "CS-020" && item.message.includes("MissingService"))?.location?.line ?? 0) > 1);
    assert.equal(result.files.some((file) => file.includes(`${path.sep}obj${path.sep}`)), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Roslyn DI analysis recognizes inferred and extension registrations", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-di-"));
  try {
    await writeFile(path.join(directory, "Program.cs"), `
var settings = new PersistenceSettings();
builder.Services.AddSingleton(settings);
builder.Services.AddPersistence();
builder.Services.AddScoped<IReportService, ReportService>();
`, "utf8");
    await writeFile(path.join(directory, "Persistence.cs"), `
public sealed class PersistenceSettings { }
public interface IReportService { }
public sealed class ReportService(PersistenceSettings settings) : IReportService { }
public interface IPersistenceService { }
public sealed class PersistenceService { }
public static class PersistenceExtensions
{
  public static IServiceCollection AddPersistence(this IServiceCollection services)
      => services.AddScoped<IPersistenceService, PersistenceService>();
}
`, "utf8");
    const result = await scanCsharpProject(directory);
    assert.equal(result.scan.anomalies.some((item) => item.code === "CS-020"), false);
    assert.ok(result.registrations.some((item) => item.serviceType === "PersistenceSettings"));
    assert.ok(result.registrations.some((item) => item.serviceType === "IPersistenceService"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("project units remain contiguous when oversized files are skipped", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-size-"));
  try {
    await writeFile(path.join(directory, "A-Large.cs"), `/*${"x".repeat(300)}*/`, "utf8");
    await writeFile(path.join(directory, "B-Small.cs"), "class B { string M() => service.GetAsync().Result; }", "utf8");
    const result = await scanCsharpProject(directory, { maxBytes: 200 });
    assert.equal(result.scan.units.length, 1);
    assert.equal(result.scan.units[0]?.index, 0);
    assert.ok(result.scan.anomalies.some((item) => item.code === "CS-001" && item.unitIndex === 0));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CS-011 recognizes a transactional coordinator wrapper", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-transaction-wrapper-"));
  try {
    await writeFile(path.join(directory, "Service.cs"), `
public sealed class WriteCoordinator
{
  public Task RunAsync(Func<Task> action) => action();
}
public sealed class Service
{
  public Task Save(WriteCoordinator writes, AppDbContext db) => writes.RunAsync(async () =>
  {
    await db.SaveChangesAsync();
    await db.SaveChangesAsync();
  });
}
`, "utf8");
    const result = await scanCsharpProject(directory);
    assert.equal(result.scan.anomalies.some((item) => item.code === "CS-011"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CS-011 keeps independent endpoint lambdas in separate transaction scopes", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-transaction-"));
  try {
    await writeFile(path.join(directory, "Endpoints.cs"), `
public static class Endpoints
{
  public static void MapCommon(WebApplication app)
  {
    app.MapPost("/one", async (AppDbContext db) => { await db.SaveChangesAsync(); });
    app.MapPost("/two", async (AppDbContext db) => { await db.SaveChangesAsync(); });
  }
}
`, "utf8");
    const result = await scanCsharpProject(directory);
    assert.equal(result.scan.anomalies.some((item) => item.code === "CS-011"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("verify-change reports only findings on added lines and emits SARIF", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "csharp-xray-change-"));
  try {
    await execFileAsync("git", ["init", "-q"], { cwd: directory });
    await writeFile(path.join(directory, "Sample.cs"), "public class A { string Stable() => \"ok\"; }\n", "utf8");
    await execFileAsync("git", ["add", "Sample.cs"], { cwd: directory });
    await execFileAsync("git", ["-c", "user.name=CSX", "-c", "user.email=csx@example.test", "commit", "-qm", "baseline"], { cwd: directory });
    await writeFile(path.join(directory, "Sample.cs"), "public class A { string Stable() => \"ok\"; string Read() => service.GetAsync().Result; }\n", "utf8");
    await writeFile(path.join(directory, "Untracked.cs"), "public class B\n{ }\n", "utf8");
    const result = await verifyCsharpChange(directory, "HEAD");
    assert.deepEqual(result.scan.anomalies.map((item) => item.code), ["CS-001"]);
    assert.deepEqual(result.changedFiles, ["Sample.cs", "Untracked.cs"]);
    assert.deepEqual(result.changedLines["Untracked.cs"], [1, 2]);
    const sarif = toSarif(result.scan);
    assert.equal(sarif.version, "2.1.0");
    assert.equal(sarif.runs[0]?.results.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rule catalog is complete through CS-021", () => {
  assert.deepEqual([...CSHARP_RULES], Array.from({ length: 21 }, (_, index) => `CS-${String(index + 1).padStart(3, "0")}`));
});
