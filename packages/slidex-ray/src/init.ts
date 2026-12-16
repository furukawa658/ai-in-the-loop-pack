import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractBrandFromPptx } from "./brand.js";
import type { SlidexConfig } from "./config.js";

export interface InitOptions {
  preset?: "default" | "jp-biz" | "minimal";
  fromPptx?: string;
  outPath?: string;
  force?: boolean;
}

const PRESETS: Record<NonNullable<InitOptions["preset"]>, SlidexConfig> = {
  default: {
    version: 1,
    defaultProfile: "presentation",
    typography: {
      allowedFontFamilies: ["Segoe UI", "Arial", "Meiryo UI", "Yu Gothic UI"],
      minBodyFontSizePt: 11,
      minTitleFontSizePt: 20,
      enforceConsistentFamily: true
    },
    palette: {
      allowedHex: ["#0F172A", "#2563EB", "#F8FAFC", "#64748B", "#DC2626"],
      toleranceDeltaE: 3,
      checkShapes: true,
      checkText: true
    },
    delivery: {
      enableDefaultPlaceholders: true,
      forbiddenPatterns: ["DRAFT", "CONFIDENTIAL_WIP"],
      disallowHiddenSlides: true
    }
  },
  "jp-biz": {
    version: 1,
    defaultProfile: "presentation",
    typography: {
      allowedFontFamilies: ["Yu Gothic UI", "Meiryo UI", "BIZ UDPGothic"],
      minBodyFontSizePt: 12,
      minTitleFontSizePt: 22,
      enforceConsistentFamily: true
    },
    palette: {
      allowedHex: ["#1E293B", "#0284C7", "#F1F5F9", "#475569", "#E11D48"],
      toleranceDeltaE: 3,
      checkShapes: true,
      checkText: true
    },
    delivery: {
      enableDefaultPlaceholders: true,
      forbiddenPatterns: ["社外秘_DRAFT", "要確認", "仮作成"],
      disallowHiddenSlides: true
    }
  },
  minimal: {
    version: 1,
    defaultProfile: "presentation",
    delivery: {
      enableDefaultPlaceholders: true,
      disallowHiddenSlides: true
    }
  }
};

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export async function runInitCommand(options: InitOptions = {}): Promise<{
  writtenPath: string;
  config: SlidexConfig;
  source: string;
}> {
  const writtenPath = path.resolve(options.outPath ?? "slidex.config.json");
  if (await exists(writtenPath) && !options.force) {
    throw new Error(`SLIDEX_INIT_EXISTS: ${writtenPath} already exists. Pass --force to overwrite it.`);
  }

  let config: SlidexConfig;
  let source: string;
  if (options.fromPptx) {
    const sourcePath = path.resolve(options.fromPptx);
    const extracted = extractBrandFromPptx(await readFile(sourcePath));
    config = {
      version: 1,
      defaultProfile: "presentation",
      typography: {
        allowedFontFamilies: extracted.fontFamilies.length > 0
          ? extracted.fontFamilies
          : ["Meiryo UI", "Segoe UI"],
        minBodyFontSizePt: Math.max(10, extracted.minObservedBodyPt),
        minTitleFontSizePt: Math.max(18, extracted.minObservedTitlePt),
        enforceConsistentFamily: true
      },
      palette: {
        allowedHex: extracted.topHexColors.length > 0
          ? extracted.topHexColors.slice(0, 6)
          : ["#0F172A", "#2563EB", "#F8FAFC"],
        toleranceDeltaE: 3,
        checkShapes: true,
        checkText: true
      },
      delivery: {
        enableDefaultPlaceholders: true,
        disallowHiddenSlides: true
      }
    };
    source = `extracted:${path.basename(sourcePath)}`;
  } else {
    const preset = options.preset ?? "default";
    const template = PRESETS[preset];
    if (!template) {
      throw new Error("SLIDEX_INIT_INVALID_PRESET: Use default, jp-biz, or minimal.");
    }
    config = structuredClone(template);
    source = `preset:${preset}`;
  }

  await mkdir(path.dirname(writtenPath), { recursive: true });
  await writeFile(writtenPath, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: "utf8",
    flag: options.force ? "w" : "wx"
  });
  return { writtenPath, config, source };
}
