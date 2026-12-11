import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { collectPythonFiles, parsePythonModule } from "./parser.js";

export interface PythonScaffoldInput {
  rootDir: string;
  kind: "service" | "router" | "model" | "repository" | "cli" | "test";
  name: string;
  targetPath?: string;
  dryRun?: boolean;
}

export interface PythonScaffoldResult {
  suggestedPath: string;
  detectedConventions: { usesAsync: boolean; frameworks: string[] };
  code: string;
  written: boolean;
}

function pascalCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1).toLowerCase()}`)
    .join("");
}

function snakeCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function defaultPath(kind: PythonScaffoldInput["kind"], snake: string): string {
  switch (kind) {
    case "service": return `src/services/${snake}_service.py`;
    case "router": return `src/routers/${snake}_router.py`;
    case "model": return `src/models/${snake}.py`;
    case "repository": return `src/repositories/${snake}_repository.py`;
    case "cli": return `src/cli/${snake}_cli.py`;
    case "test": return `tests/test_${snake}.py`;
  }
}

function template(kind: PythonScaffoldInput["kind"], pascal: string, snake: string, asyncStyle: boolean, frameworks: string[]): string {
  const asyncPrefix = asyncStyle ? "async " : "";
  const awaitPrefix = asyncStyle ? "await " : "";
  switch (kind) {
    case "model": return [
      "from __future__ import annotations",
      "",
      "from datetime import datetime, timezone",
      "",
      "from pydantic import BaseModel, ConfigDict, Field",
      "",
      "",
      `class ${pascal}Base(BaseModel):`,
      "    model_config = ConfigDict(strict=True, extra=\"forbid\")",
      "",
      "    name: str = Field(..., min_length=1, max_length=128)",
      "    tags: list[str] = Field(default_factory=list)",
      "",
      "",
      `class ${pascal}Create(${pascal}Base):`,
      "    pass",
      "",
      "",
      `class ${pascal}Read(${pascal}Base):`,
      "    id: str",
      "    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))",
      ""
    ].join("\n");
    case "service": return [
      "from __future__ import annotations",
      "",
      "import logging",
      "from typing import Protocol",
      "",
      "logger = logging.getLogger(__name__)",
      "",
      "",
      `class ${pascal}RepositoryProtocol(Protocol):`,
      `    ${asyncPrefix}def fetch_by_id(self, entity_id: str) -> dict[str, object] | None: ...`,
      "",
      "",
      `class ${pascal}Service:`,
      `    def __init__(self, repository: ${pascal}RepositoryProtocol) -> None:`,
      "        self._repository = repository",
      "",
      `    ${asyncPrefix}def get_or_raise(self, entity_id: str) -> dict[str, object]:`,
      `        record = ${awaitPrefix}self._repository.fetch_by_id(entity_id)`,
      "        if record is None:",
      `            logger.warning("${pascal} not found: entity_id=%s", entity_id)`,
      `            raise LookupError(f"${pascal} not found: {entity_id}")`,
      "        return record",
      ""
    ].join("\n");
    case "router": return [
      "from __future__ import annotations",
      "",
      "from fastapi import APIRouter, HTTPException, status",
      "",
      `router = APIRouter(prefix="/${snake.replace(/_/g, "-")}", tags=["${snake}"])`,
      "",
      "",
      "@router.get(\"/{entity_id}\")",
      `${asyncPrefix}def get_${snake}(entity_id: str) -> dict[str, str]:`,
      "    if not entity_id:",
      "        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=\"entity_id is required\")",
      "    return {\"id\": entity_id}",
      ""
    ].join("\n");
    case "repository": return [
      "from __future__ import annotations",
      "",
      frameworks.includes("sqlalchemy") ? "from sqlalchemy.orm import Session" : "from pathlib import Path",
      "",
      "",
      `class ${pascal}Repository:`,
      "    pass",
      ""
    ].join("\n");
    case "cli": return [
      "from __future__ import annotations",
      "",
      "import typer",
      "",
      "app = typer.Typer(no_args_is_help=True)",
      "",
      "",
      "@app.command()",
      `def run(target: str = typer.Argument(..., help="Target ${snake} identifier")) -> None:`,
      "    typer.echo(f\"Processed: {target}\")",
      "",
      "",
      "if __name__ == \"__main__\":",
      "    app()",
      ""
    ].join("\n");
    case "test": return [
      "from __future__ import annotations",
      "",
      "import pytest",
      "",
      "",
      asyncStyle ? "@pytest.mark.anyio" : "",
      `${asyncPrefix}def test_${snake}_happy_path() -> None:`,
      "    assert True",
      ""
    ].filter((line, index, values) => line.length > 0 || values[index - 1]?.length !== 0).join("\n");
  }
}

export async function runPythonScaffold(input: PythonScaffoldInput): Promise<PythonScaffoldResult> {
  const files = await collectPythonFiles(input.rootDir);
  const modules = await Promise.all(files.map((file) => parsePythonModule(input.rootDir, file)));
  const frameworks = [...new Set(modules.flatMap((module) => module.frameworks))].sort();
  const symbols = modules.flatMap((module) => module.symbols);
  const asyncCount = symbols.filter((symbol) => symbol.kind.startsWith("async_")).length;
  const syncCount = symbols.filter((symbol) => symbol.kind === "function" || symbol.kind === "method").length;
  const usesAsync = asyncCount > 0 && asyncCount >= syncCount;
  const pascal = pascalCase(input.name);
  const snake = snakeCase(input.name);
  const suggestedPath = input.targetPath ?? defaultPath(input.kind, snake);
  const code = template(input.kind, pascal, snake, usesAsync, frameworks);
  if (input.dryRun !== true) {
    const absolute = path.resolve(input.rootDir, suggestedPath);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, code, "utf8");
  }
  return {
    suggestedPath,
    detectedConventions: { usesAsync, frameworks },
    code,
    written: input.dryRun !== true
  };
}
