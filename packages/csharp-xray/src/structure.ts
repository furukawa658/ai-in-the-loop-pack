import { readFile } from "node:fs/promises";
import path from "node:path";

export interface CsharpEndpointStructure {
  method: string;
  route: string;
  requiresAuth: boolean;
  usesAsNoTracking: boolean;
}

export interface CsharpDbContextStructure {
  name: string;
  dbSets: string[];
  unconfiguredDecimals: string[];
}

export interface CsharpStructure {
  fileKind: "cs" | "csproj" | "web.config" | "other";
  targetFramework?: string;
  nullableEnabled?: boolean;
  hostingModel?: "inprocess" | "outofprocess" | "unspecified";
  endpoints: CsharpEndpointStructure[];
  dbContexts: CsharpDbContextStructure[];
  diRegistrations: Array<{ lifetime: string; service: string; implementation: string }>;
  staticMutableFields: string[];
}

export interface CsharpStructureSnapshot {
  schemaVersion: "1.0.0";
  filePath: string;
  inspectedAt: string;
  structure: CsharpStructure;
}

export function inspectCsharpStructureContent(filePath: string, content: string): CsharpStructureSnapshot {
  const absolute = path.resolve(filePath);
  const baseName = path.basename(filePath).toLowerCase();
  const common = { endpoints: [], dbContexts: [], diRegistrations: [], staticMutableFields: [] };
  if (baseName.endsWith(".csproj")) {
    const targetFramework = content.match(/<TargetFramework>([^<]+)<\/TargetFramework>/i)?.[1]?.trim();
    const nullable = content.match(/<Nullable>([^<]+)<\/Nullable>/i)?.[1]?.trim().toLowerCase();
    return {
      schemaVersion: "1.0.0", filePath: absolute, inspectedAt: new Date().toISOString(),
      structure: { fileKind: "csproj", targetFramework, nullableEnabled: nullable === "enable", ...common }
    };
  }
  if (baseName === "web.config") {
    const model = content.match(/hostingModel\s*=\s*"(inprocess|outofprocess)"/i)?.[1]?.toLowerCase();
    return {
      schemaVersion: "1.0.0", filePath: absolute, inspectedAt: new Date().toISOString(),
      structure: { fileKind: "web.config", hostingModel: (model as "inprocess" | "outofprocess" | undefined) ?? "unspecified", ...common }
    };
  }
  if (!baseName.endsWith(".cs")) {
    return { schemaVersion: "1.0.0", filePath: absolute, inspectedAt: new Date().toISOString(), structure: { fileKind: "other", ...common } };
  }

  const endpoints: CsharpEndpointStructure[] = [];
  const endpoint = /\b(app|group)\.(MapGet|MapPost|MapPut|MapDelete|MapPatch)\s*\(\s*"([^"]+)"[\s\S]{0,1600}?\)\s*(?:\.[A-Za-z]+\s*\([^)]*\))*\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = endpoint.exec(content)) !== null) {
    const statement = match[0];
    endpoints.push({
      method: (match[2] ?? "").replace("Map", "").toUpperCase(),
      route: match[3] ?? "",
      requiresAuth: (match[1] === "group" && /\.RequireAuthorization\s*\(/.test(content.slice(0, match.index))) || /\.RequireAuthorization\s*\(/.test(statement),
      usesAsNoTracking: /\.AsNoTracking\s*\(/.test(statement)
    });
  }

  const dbContexts: CsharpDbContextStructure[] = [];
  const dbContext = /\bclass\s+([A-Za-z0-9_]+)\s*:\s*(?:IdentityDbContext|DbContext)\b/g;
  while ((match = dbContext.exec(content)) !== null) {
    const dbSets: string[] = [];
    const dbSet = /\bDbSet<([A-Za-z0-9_]+)>\s+([A-Za-z0-9_]+)\s*\{/g;
    let setMatch: RegExpExecArray | null;
    while ((setMatch = dbSet.exec(content)) !== null) dbSets.push(`${setMatch[2]}<${setMatch[1]}>`);
    dbContexts.push({ name: match[1] ?? "", dbSets, unconfiguredDecimals: [] });
  }
  const unconfiguredDecimals: string[] = [];
  const decimal = /\bpublic\s+decimal\??\s+([A-Za-z0-9_]+)\s*\{\s*get;/g;
  while ((match = decimal.exec(content)) !== null) {
    const property = match[1] ?? "";
    if (!new RegExp(`Property\\s*\\([^)]*\\.${property}\\s*\\)\\s*\\.HasPrecision`).test(content)
      && !/\[Column\s*\(\s*TypeName\s*=\s*"decimal/.test(content.slice(Math.max(0, match.index - 160), match.index))) {
      unconfiguredDecimals.push(property);
    }
  }
  if (unconfiguredDecimals.length > 0) {
    if (dbContexts.length === 0) dbContexts.push({ name: path.basename(filePath, ".cs"), dbSets: [], unconfiguredDecimals });
    else dbContexts[0]!.unconfiguredDecimals.push(...unconfiguredDecimals);
  }

  const diRegistrations: Array<{ lifetime: string; service: string; implementation: string }> = [];
  const registration = /\bAdd(Singleton|Scoped|Transient)\s*<\s*([^,>\s]+)(?:\s*,\s*([^>\s]+))?\s*>/g;
  while ((match = registration.exec(content)) !== null) {
    diRegistrations.push({ lifetime: match[1] ?? "", service: match[2] ?? "", implementation: match[3] ?? match[2] ?? "" });
  }
  const staticMutableFields: string[] = [];
  const mutable = /\b(?:private|internal|public)\s+static\s+(?!readonly\b)(Dictionary|List|HashSet|ConcurrentDictionary|DataTable)(?:<[^>]+>)?\s+([A-Za-z0-9_]+)\s*=/g;
  while ((match = mutable.exec(content)) !== null) staticMutableFields.push(`${match[1]} ${match[2]}`);

  return {
    schemaVersion: "1.0.0", filePath: absolute, inspectedAt: new Date().toISOString(),
    structure: { fileKind: "cs", endpoints, dbContexts, diRegistrations, staticMutableFields }
  };
}

export async function inspectCsharpStructure(filePath: string): Promise<CsharpStructureSnapshot> {
  const content = (await readFile(path.resolve(filePath))).toString("utf8");
  return inspectCsharpStructureContent(filePath, content);
}
