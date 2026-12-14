import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export interface BlazorScaffoldResult {
  schemaVersion: "1.0.0";
  directory: string;
  componentName: string;
  route: string;
  files: string[];
  overwritten: string[];
}

function componentName(value: unknown): string {
  const name = String(value ?? "").trim();
  if (!/^[A-Z][A-Za-z0-9_]*$/.test(name)) throw new Error("componentName must start with an uppercase letter and contain only letters, digits, and underscores.");
  return name;
}

function routeValue(value: unknown): string {
  const route = String(value ?? "").trim();
  if (!route.startsWith("/")) throw new Error("route must start with '/'.");
  if (/\r|\n/.test(route) || route.includes('"')) throw new Error("route contains invalid characters.");
  return route;
}

async function exists(filePath: string): Promise<boolean> {
  try { await stat(filePath); return true; } catch { return false; }
}

export async function scaffoldBlazor(targetDirectory: string, rawName: unknown, rawRoute: unknown, overwrite = false): Promise<BlazorScaffoldResult> {
  const directory = path.resolve(targetDirectory);
  const name = componentName(rawName);
  const route = routeValue(rawRoute);
  await mkdir(directory, { recursive: true });
  const razorPath = path.join(directory, `${name}.razor`);
  const codePath = path.join(directory, `${name}.razor.cs`);
  const cssPath = path.join(directory, `${name}.razor.css`);
  const files = [razorPath, codePath, cssPath];
  const overwritten: string[] = [];
  for (const file of files) {
    if (await exists(file)) {
      if (!overwrite) throw new Error(`Refusing to overwrite an existing scaffold file: ${file}`);
      overwritten.push(file);
    }
  }
  const razor = `@page "${route}"
@rendermode InteractiveServer

<PageTitle>${name}</PageTitle>

<div class="container py-4">
    <div class="row justify-content-center">
        <div class="col-12 col-lg-8">
            <h1>${name}</h1>
            <EditForm Model="Model" OnValidSubmit="HandleValidSubmitAsync">
                <DataAnnotationsValidator />
                <ValidationSummary />
                <div class="mb-3">
                    <label for="${name.toLowerCase()}-title" class="form-label">Title</label>
                    <InputText id="${name.toLowerCase()}-title" class="form-control" @bind-Value="Model.Title" />
                </div>
                <button class="btn btn-primary" type="submit" disabled="@IsSubmitting">Save</button>
            </EditForm>
        </div>
    </div>
</div>
`;
  const code = `using System.ComponentModel.DataAnnotations;

namespace App.Components.Pages;

public partial class ${name} : IDisposable
{
    private readonly CancellationTokenSource cancellationTokenSource = new();
    private ${name}FormModel Model { get; set; } = new();
    private bool IsSubmitting { get; set; }

    private async Task HandleValidSubmitAsync()
    {
        if (IsSubmitting) return;
        IsSubmitting = true;
        try
        {
            await Task.Delay(1, cancellationTokenSource.Token);
        }
        finally
        {
            IsSubmitting = false;
        }
    }

    public void Dispose()
    {
        cancellationTokenSource.Cancel();
        cancellationTokenSource.Dispose();
    }

    private sealed class ${name}FormModel
    {
        [Required(ErrorMessage = "Title is required.")]
        [StringLength(100)]
        public string Title { get; set; } = string.Empty;
    }
}
`;
  const css = `:host {
    display: block;
}

.container {
    max-width: 64rem;
}
`;
  await Promise.all([
    writeFile(razorPath, razor, "utf8"),
    writeFile(codePath, code, "utf8"),
    writeFile(cssPath, css, "utf8")
  ]);
  return { schemaVersion: "1.0.0", directory, componentName: name, route, files, overwritten };
}
