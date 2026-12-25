import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { QualityProfile } from "./scanner.js";

export interface TypographyConfig {
  allowedFontFamilies?: string[];
  minBodyFontSizePt?: number;
  minTitleFontSizePt?: number;
  enforceConsistentFamily?: boolean;
}

export interface PaletteConfig {
  allowedHex?: string[];
  toleranceDeltaE?: number;
  checkShapes?: boolean;
  checkText?: boolean;
}

export interface DeliveryConfig {
  forbiddenPatterns?: string[];
  disallowHiddenSlides?: boolean;
  enableDefaultPlaceholders?: boolean;
}

export interface SafeMargin {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface LayoutConfig {
  safeMargin?: SafeMargin;
}

export interface SlidexConfig {
  $schema?: string;
  version: 1;
  defaultProfile?: QualityProfile;
  typography?: TypographyConfig;
  palette?: PaletteConfig;
  delivery?: DeliveryConfig;
  layout?: LayoutConfig;
}

export interface ResolvedConfig {
  config: SlidexConfig | null;
  configPath: string | null;
  configHash: string;
}

const CONFIG_FILE_NAME = "slidex.config.json";
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const QUALITY_PROFILES = new Set<QualityProfile>(["presentation", "plan", "partial"]);

function configError(sourcePath: string, message: string): Error {
  return new Error(`SLIDEX_CONFIG_INVALID (${sourcePath}): ${message}`);
}

function optionalNumber(
  source: Record<string, unknown>,
  key: string,
  sourcePath: string,
  minimum: number,
  maximum = Number.POSITIVE_INFINITY
): number | undefined {
  const value = source[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw configError(sourcePath, `"${key}" must be a finite number from ${minimum} to ${maximum}.`);
  }
  return value;
}

function optionalBoolean(
  source: Record<string, unknown>,
  key: string,
  sourcePath: string
): boolean | undefined {
  const value = source[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw configError(sourcePath, `"${key}" must be a boolean.`);
  }
  return value;
}

function nonEmptyStringArray(
  source: Record<string, unknown>,
  key: string,
  sourcePath: string
): string[] | undefined {
  const value = source[key];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw configError(sourcePath, `"${key}" must contain only non-empty strings.`);
  }
  return value.map((item) => item.trim());
}

export function validateSlidexConfig(value: unknown, sourcePath = CONFIG_FILE_NAME): SlidexConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw configError(sourcePath, "the root must be an object.");
  }
  const source = value as Record<string, unknown>;
  if (source.version !== 1) {
    throw configError(sourcePath, '"version" must be 1.');
  }
  if (source.$schema !== undefined && typeof source.$schema !== "string") {
    throw configError(sourcePath, '"$schema" must be a string.');
  }
  if (source.defaultProfile !== undefined
    && (typeof source.defaultProfile !== "string"
      || !QUALITY_PROFILES.has(source.defaultProfile as QualityProfile))) {
    throw configError(sourcePath, '"defaultProfile" must be presentation, plan, or partial.');
  }

  const config: SlidexConfig = { version: 1 };
  if (source.$schema !== undefined) {
    config.$schema = source.$schema;
  }
  if (source.defaultProfile !== undefined) {
    config.defaultProfile = source.defaultProfile as QualityProfile;
  }

  if (source.typography !== undefined) {
    if (typeof source.typography !== "object" || source.typography === null || Array.isArray(source.typography)) {
      throw configError(sourcePath, '"typography" must be an object.');
    }
    const typography = source.typography as Record<string, unknown>;
    config.typography = {
      allowedFontFamilies: nonEmptyStringArray(typography, "allowedFontFamilies", sourcePath),
      minBodyFontSizePt: optionalNumber(typography, "minBodyFontSizePt", sourcePath, 6, 144),
      minTitleFontSizePt: optionalNumber(typography, "minTitleFontSizePt", sourcePath, 6, 144),
      enforceConsistentFamily: optionalBoolean(typography, "enforceConsistentFamily", sourcePath)
    };
  }

  if (source.palette !== undefined) {
    if (typeof source.palette !== "object" || source.palette === null || Array.isArray(source.palette)) {
      throw configError(sourcePath, '"palette" must be an object.');
    }
    const palette = source.palette as Record<string, unknown>;
    const allowedHex = nonEmptyStringArray(palette, "allowedHex", sourcePath);
    if (allowedHex?.some((color) => !HEX_COLOR_PATTERN.test(color))) {
      throw configError(sourcePath, '"palette.allowedHex" must contain only #RRGGBB colors.');
    }
    config.palette = {
      allowedHex: allowedHex?.map((color) => color.toUpperCase()),
      toleranceDeltaE: optionalNumber(palette, "toleranceDeltaE", sourcePath, 0, 100),
      checkShapes: optionalBoolean(palette, "checkShapes", sourcePath),
      checkText: optionalBoolean(palette, "checkText", sourcePath)
    };
  }

  if (source.delivery !== undefined) {
    if (typeof source.delivery !== "object" || source.delivery === null || Array.isArray(source.delivery)) {
      throw configError(sourcePath, '"delivery" must be an object.');
    }
    const delivery = source.delivery as Record<string, unknown>;
    const forbiddenPatterns = nonEmptyStringArray(delivery, "forbiddenPatterns", sourcePath);
    for (const pattern of forbiddenPatterns ?? []) {
      try {
        new RegExp(pattern);
      } catch {
        throw configError(sourcePath, `"delivery.forbiddenPatterns" contains invalid regex: ${pattern}`);
      }
    }
    config.delivery = {
      forbiddenPatterns,
      disallowHiddenSlides: optionalBoolean(delivery, "disallowHiddenSlides", sourcePath),
      enableDefaultPlaceholders: optionalBoolean(delivery, "enableDefaultPlaceholders", sourcePath)
    };
  }

  if (source.layout !== undefined) {
    if (typeof source.layout !== "object" || source.layout === null || Array.isArray(source.layout)) {
      throw configError(sourcePath, '"layout" must be an object.');
    }
    const safeMargin = (source.layout as Record<string, unknown>).safeMargin;
    config.layout = {};
    if (safeMargin !== undefined) {
      if (typeof safeMargin !== "object" || safeMargin === null || Array.isArray(safeMargin)) {
        throw configError(sourcePath, '"layout.safeMargin" must be an object.');
      }
      const margin = safeMargin as Record<string, unknown>;
      const side = (key: keyof SafeMargin): number => {
        const value = optionalNumber(margin, key, sourcePath, 0, 0.45);
        if (value === undefined) {
          throw configError(sourcePath, `"layout.safeMargin.${key}" is required.`);
        }
        return value;
      };
      config.layout.safeMargin = { left: side("left"), right: side("right"), top: side("top"), bottom: side("bottom") };
    }
  }

  return config;
}

export function findConfigPath(targetPath: string, stopAtDir?: string): string | null {
  const resolvedTarget = path.resolve(targetPath);
  const stats = statSync(resolvedTarget, { throwIfNoEntry: false });
  let current = stats?.isDirectory() ? resolvedTarget : path.dirname(resolvedTarget);
  const stopAt = path.resolve(stopAtDir ?? path.parse(current).root);
  while (true) {
    const candidate = path.join(current, CONFIG_FILE_NAME);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
    if (current === stopAt || current === path.dirname(current)) {
      break;
    }
    current = path.dirname(current);
  }
  return null;
}

export function loadAndValidateConfig(targetPath: string, explicitConfigPath?: string): ResolvedConfig {
  const configPath = explicitConfigPath
    ? path.resolve(explicitConfigPath)
    : findConfigPath(targetPath);
  if (!configPath) {
    return { config: null, configPath: null, configHash: "default:none" };
  }
  if (!existsSync(configPath) || !statSync(configPath).isFile()) {
    throw new Error(`SLIDEX_CONFIG_NOT_FOUND: ${configPath}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error: unknown) {
    throw new Error(`SLIDEX_CONFIG_PARSE_ERROR (${configPath}): ${error instanceof Error ? error.message : String(error)}`);
  }
  const config = validateSlidexConfig(parsed, configPath);
  const digest = createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 16);
  return { config, configPath, configHash: `sha256:${digest}` };
}
