import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectBlazorImpact } from "../src/project.js";
import { scanBlazorProject } from "../src/project.js";
import { applyBlazorEdits, editsFromScan, repairBlazorSource } from "../src/repair.js";
import { scaffoldBlazor } from "../src/scaffold.js";
import { scanBlazorContent } from "../src/scanner.js";

function codes(source: string, filePath = "Sample.razor"): string[] {
  return scanBlazorContent(filePath, source).anomalies.map((item) => item.code);
}

test("detects async lifecycle and JSInterop boundary defects in razor blocks", () => {
  const source = `@page "/orders"
@code {
    protected override void OnInitialized() {
        var order = service.GetAsync().Result;
    }

    protected override async Task OnInitializedAsync() {
        await JSRuntime.InvokeVoidAsync("init");
    }
}`;
  const result = scanBlazorContent("Orders.razor", source);
  assert.ok(result.anomalies.some((item) => item.code === "BLZ-001"));
  assert.ok(result.anomalies.some((item) => item.code === "BLZ-002"));
  const blocking = result.anomalies.find((item) => item.code === "BLZ-001");
  assert.ok((blocking?.location?.line ?? 0) >= 3);
});

test("detects render loop, subscription leak, and parameter mutation", () => {
  const source = `public partial class Sample : ComponentBase {
    [Parameter]
    public string Value { get; set; }
    protected override void OnAfterRender(bool firstRender) { StateHasChanged(); }
    protected override void OnInitialized() { EventBus.Changed += Handle; Value = "changed"; }
    private void Handle() {}
}`;
  const result = scanBlazorContent("Sample.razor.cs", source);
  for (const code of ["BLZ-003", "BLZ-004", "BLZ-006"]) {
    assert.ok(result.anomalies.some((item) => item.code === code), code);
  }
});

test("detects and safely edits binding, foreach, render mode, and form defects", () => {
  const source = `@page "/products"
<Lookup Value="model.Name" ValueChanged="value => model.Name = value" @onchange="Changed" />
@foreach (var item in Items) { <ProductRow Item="item" /> }
<EditForm Model="model" EditContext="context">
  <InputText @bind-Value="model.Name" />
</EditForm>`;
  const result = scanBlazorContent("Products.razor", source, { defaultRenderMode: "InteractiveServer" });
  for (const code of ["BLZ-007", "BLZ-008", "BLZ-009", "BLZ-011", "BLZ-012"]) {
    assert.ok(result.anomalies.some((item) => item.code === code), code);
  }
  const applied = applyBlazorEdits(source, editsFromScan(source, result));
  assert.match(applied.source, /ValueExpression="@\(\(\) => model\.Name\)"/);
  assert.match(applied.source, /@key="item"/);
  assert.match(applied.source, /@rendermode InteractiveServer/);
  assert.doesNotMatch(applied.source, /EditContext="context"/);
  assert.match(applied.source, /<DataAnnotationsValidator \/>/);
});

test("detects server-only injection, unsafe HTML, CSS isolation, and route mismatch", () => {
  const razor = `@page "/orders/{Id:int}"
@rendermode InteractiveWebAssembly
@inject DbContext Orders
<div>@((MarkupString)Html)</div>
@code {
  [Parameter]
  public Guid Id { get; set; }
}`;
  const razorResult = scanBlazorContent("Order.razor", razor);
  for (const code of ["BLZ-010", "BLZ-014", "BLZ-016"]) {
    assert.ok(razorResult.anomalies.some((item) => item.code === code), code);
  }
  const cssResult = scanBlazorContent("Order.razor.css", ".ChildCard { color: red; }\n.btn { display: block; }");
  assert.equal(cssResult.anomalies.filter((item) => item.code === "BLZ-015").length, 2);
});

test("detects Task.Run renderer access", () => {
  const result = scanBlazorContent("Worker.razor.cs", "public class Worker { async Task RunAsync() { await Task.Run(() => StateHasChanged()); } }");
  assert.ok(result.anomalies.some((item) => item.code === "BLZ-005"));
  const separated = scanBlazorContent("Worker.razor.cs", "public class Worker { async Task RunAsync() { await Task.Run(() => Compute()); StateHasChanged(); } }");
  assert.equal(separated.anomalies.some((item) => item.code === "BLZ-005"), false);
});

test("recognizes common JSRuntime aliases and avoids conditional render false positives", () => {
  const js = scanBlazorContent("Sample.razor", `@code {
  protected override async Task OnInitializedAsync() { await JS.InvokeVoidAsync("init"); }
}`);
  assert.ok(js.anomalies.some((item) => item.code === "BLZ-002"));
  const conditional = scanBlazorContent("Sample.razor.cs", "public class Sample { void OnAfterRender(bool firstRender) { if (NeedsRefresh()) StateHasChanged(); } }");
  assert.equal(conditional.anomalies.some((item) => item.code === "BLZ-003"), false);
  const unrelatedConditional = scanBlazorContent("Sample.razor.cs", "public class Sample { void OnAfterRender(bool firstRender) { if (NeedsLog()) Log(); StateHasChanged(); } }");
  assert.ok(unrelatedConditional.anomalies.some((item) => item.code === "BLZ-003"));
});

test("does not report findings for safe Blazor source", () => {
  assert.deepEqual(codes(`@page "/orders/{Id:int}"
@rendermode InteractiveServer
<EditForm Model="model"><DataAnnotationsValidator /><InputNumber @bind-Value="model.Id" /></EditForm>
@code {
  [Parameter] public int Id { get; set; }
}`), []);
});

test("promotes synchronous lifecycle methods during bounded repair", () => {
  const source = `@page "/orders"
@code {
  protected override void OnInitialized() {
    var item = service.GetAsync().Result;
  }
}`;
  const repaired = repairBlazorSource("Orders.razor", source);
  assert.match(repaired.source, /async Task OnInitializedAsync\(\)/);
  assert.match(repaired.source, /await service\.GetAsync\(\)/);
  assert.equal(repaired.after.anomalies.some((item) => item.code === "BLZ-001"), false);
});

test("scans DI, component graph, and blast radius across a project", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "blazor-xray-project-"));
  try {
    const pages = path.join(root, "Pages");
    const components = path.join(root, "Components");
    await mkdir(pages, { recursive: true });
    await mkdir(components, { recursive: true });
    await writeFile(path.join(root, "Program.cs"), "var builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddRazorComponents();", "utf8");
    await writeFile(path.join(pages, "Orders.razor"), `@page "/orders"
@rendermode InteractiveServer
@inject IOrderService Orders
<OrderCard />`, "utf8");
    await writeFile(path.join(components, "OrderCard.razor"), "<div>Order</div>", "utf8");
    await writeFile(path.join(pages, "Order.razor"), '@page "/orders/{Id:int}"\n@rendermode InteractiveServer\n<div />', "utf8");
    await writeFile(path.join(pages, "Order.razor.cs"), "public partial class Order { [Parameter] public Guid Id { get; set; } }", "utf8");

    const project = await scanBlazorProject(root);
    assert.ok(project.scan.anomalies.some((item) => item.code === "BLZ-013"));
    assert.ok(project.scan.anomalies.some((item) => item.code === "BLZ-016"));
    const page = project.graph.nodes.find((item) => item.id === "Orders");
    const component = project.graph.nodes.find((item) => item.id === "OrderCard");
    assert.ok(page);
    assert.ok(component);
    assert.ok(project.graph.edges.some((item) => item.from === "Orders" && item.to === "OrderCard"));

    const impact = await inspectBlazorImpact(root, "OrderCard");
    assert.deepEqual(impact.directParents, ["Orders"]);
    assert.ok(impact.affectedComponents.includes("Orders"));
    assert.ok(impact.affectedRoutes.includes("/orders"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("scaffolds a page, code-behind, and CSS without scanner errors", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "blazor-xray-scaffold-"));
  try {
    const result = await scaffoldBlazor(root, "OrderEdit", "/orders/edit/{Id:int}");
    assert.equal(result.files.length, 3);
    const project = await scanBlazorProject(root);
    assert.equal(project.scan.summary.errorCount, 0, JSON.stringify(project.scan.anomalies));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
