import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { inflateSync } from "node:zlib";

export interface VisualFinding {
  id: string;
  code: "COLOR_DISTRIBUTION_IMBALANCE" | "LOW_PALETTE_CONTRAST" | "COLOR_DISTINCTION_RISK";
  severity: "warning";
  unitIndex: number;
  targetIds: string[];
  message: string;
  evidence: Record<string, unknown>;
}

export interface DominantColor {
  red: number;
  green: number;
  blue: number;
  share: number;
  luminance: number;
}

export interface VisualImageResult {
  index: number;
  path: string;
  hash: string;
  width: number;
  height: number;
  dominantColors: DominantColor[];
  findings: VisualFinding[];
}

export interface VisualScanResult {
  schemaVersion: "1.0.0";
  domain: "slidex-visual";
  provider: "pngjs-local";
  imageCount: number;
  summary: { errorCount: number; warningCount: number; infoCount: number };
  images: VisualImageResult[];
}

function luminance(red: number, green: number, blue: number): number {
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

function contrast(left: number, right: number): number {
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

interface DecodedPng {
  width: number;
  height: number;
  data: Uint8Array;
}

function paeth(left: number, above: number, upperLeft: number): number {
  const estimate = left + above - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const aboveDistance = Math.abs(estimate - above);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left;
  if (aboveDistance <= upperLeftDistance) return above;
  return upperLeft;
}

function decodePng(bytes: Buffer): DecodedPng {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(signature)) {
    throw new Error("PNG signature is invalid.");
  }
  const idat: Buffer[] = [];
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let cursor = 8;
  while (cursor + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(cursor);
    const type = bytes.toString("ascii", cursor + 4, cursor + 8);
    const data = bytes.subarray(cursor + 8, cursor + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8] ?? 0;
      colorType = data[9] ?? 0;
      interlace = data[12] ?? 0;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    cursor += 12 + length;
  }
  if (!width || !height || bitDepth !== 8 || ![2, 6].includes(colorType) || interlace !== 0) {
    throw new Error("Only non-interlaced 8-bit RGB or RGBA PNG images are supported.");
  }
  const bytesPerPixel = colorType === 6 ? 4 : 3;
  const stride = width * bytesPerPixel;
  const raw = inflateSync(Buffer.concat(idat));
  const expected = height * (stride + 1);
  if (raw.length < expected) {
    throw new Error("PNG decompressed data is truncated.");
  }
  const decoded = new Uint8Array(width * height * 4);
  const previous = new Uint8Array(stride);
  let sourceOffset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[sourceOffset++] ?? 0;
    const current = new Uint8Array(stride);
    for (let x = 0; x < stride; x += 1) {
      const rawValue = raw[sourceOffset++] ?? 0;
      const left = x >= bytesPerPixel ? current[x - bytesPerPixel]! : 0;
      const above = previous[x] ?? 0;
      const upperLeft = x >= bytesPerPixel ? previous[x - bytesPerPixel]! : 0;
      if (filter === 0) current[x] = rawValue;
      else if (filter === 1) current[x] = (rawValue + left) & 0xff;
      else if (filter === 2) current[x] = (rawValue + above) & 0xff;
      else if (filter === 3) current[x] = (rawValue + Math.floor((left + above) / 2)) & 0xff;
      else if (filter === 4) current[x] = (rawValue + paeth(left, above, upperLeft)) & 0xff;
      else throw new Error(`Unsupported PNG filter ${filter}.`);
    }
    for (let x = 0; x < width; x += 1) {
      const source = x * bytesPerPixel;
      const target = (y * width + x) * 4;
      decoded[target] = current[source]!;
      decoded[target + 1] = current[source + 1]!;
      decoded[target + 2] = current[source + 2]!;
      decoded[target + 3] = bytesPerPixel === 4 ? current[source + 3]! : 255;
    }
    previous.set(current);
  }
  return { width, height, data: decoded };
}

function dominantColors(image: DecodedPng): DominantColor[] {
  const buckets = new Map<string, { red: number; green: number; blue: number; count: number }>();
  const pixels = image.width * image.height;
  const stride = Math.max(1, Math.floor(pixels / 40_000));
  let sampled = 0;
  for (let pixel = 0; pixel < pixels; pixel += stride) {
    const offset = pixel * 4;
    if ((image.data[offset + 3] ?? 0) < 128) {
      continue;
    }
    const red = image.data[offset] ?? 0;
    const green = image.data[offset + 1] ?? 0;
    const blue = image.data[offset + 2] ?? 0;
    const key = `${red >> 4}:${green >> 4}:${blue >> 4}`;
    const bucket = buckets.get(key) ?? { red: 0, green: 0, blue: 0, count: 0 };
    bucket.red += red;
    bucket.green += green;
    bucket.blue += blue;
    bucket.count += 1;
    buckets.set(key, bucket);
    sampled += 1;
  }
  return [...buckets.values()]
    .map((bucket) => {
      const red = Math.round(bucket.red / bucket.count);
      const green = Math.round(bucket.green / bucket.count);
      const blue = Math.round(bucket.blue / bucket.count);
      return { red, green, blue, share: bucket.count / sampled, luminance: luminance(red, green, blue) };
    })
    .sort((left, right) => right.share - left.share)
    .slice(0, 8);
}

function analyzeImage(index: number, imagePath: string, bytes: Buffer): VisualImageResult {
  let image: DecodedPng;
  try {
    image = decodePng(bytes);
  } catch (error: unknown) {
    throw new Error(`Invalid PNG ${imagePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const colors = dominantColors(image);
  const findings: VisualFinding[] = [];
  const targetIds = [path.basename(imagePath)];
  const primary = colors[0]?.share ?? 0;
  const topThree = colors.slice(0, 3).reduce((sum, color) => sum + color.share, 0);
  if (primary > 0.88 || topThree < 0.92) {
    findings.push({
      id: `${index}-color-distribution`,
      code: "COLOR_DISTRIBUTION_IMBALANCE",
      severity: "warning",
      unitIndex: index,
      targetIds,
      message: "The rendered palette does not resemble a clear base, main, and accent distribution.",
      evidence: { primaryShare: primary, topThreeShare: topThree }
    });
  }
  const paletteContrast = colors.length < 2
    ? 1
    : Math.max(...colors.slice(0, 3).flatMap((left, leftIndex) =>
      colors.slice(leftIndex + 1, 3).map((right) => contrast(left.luminance, right.luminance))));
  if (paletteContrast < 2.5) {
    findings.push({
      id: `${index}-palette-contrast`,
      code: "LOW_PALETTE_CONTRAST",
      severity: "warning",
      unitIndex: index,
      targetIds,
      message: "The dominant rendered colors have weak luminance contrast.",
      evidence: { contrastRatio: paletteContrast }
    });
  }
  const hasRiskyPair = colors.slice(0, 4).some((left, leftIndex) =>
    colors.slice(leftIndex + 1, 4).some((right) => {
      const leftRed = left.red > left.green * 1.45 && left.red > left.blue * 1.35;
      const rightGreen = right.green > right.red * 1.35 && right.green > right.blue * 1.1;
      const leftGreen = left.green > left.red * 1.35 && left.green > left.blue * 1.1;
      const rightRed = right.red > right.green * 1.45 && right.red > right.blue * 1.35;
      const oppositeRedGreen = (leftRed && rightGreen) || (leftGreen && rightRed);
      return oppositeRedGreen && Math.abs(left.luminance - right.luminance) < 0.2;
    }));
  if (hasRiskyPair) {
    findings.push({
      id: `${index}-color-distinction`,
      code: "COLOR_DISTINCTION_RISK",
      severity: "warning",
      unitIndex: index,
      targetIds,
      message: "Dominant red and green colors may be hard to distinguish for color-vision-deficient viewers.",
      evidence: { dominantColors: colors.slice(0, 4) }
    });
  }
  return {
    index,
    path: path.resolve(imagePath),
    hash: createHash("sha256").update(bytes).digest("hex"),
    width: image.width,
    height: image.height,
    dominantColors: colors,
    findings
  };
}

export async function analyzeRenderedSlides(imagePaths: string[]): Promise<VisualScanResult> {
  if (imagePaths.length === 0) {
    throw new Error("At least one rendered PNG path is required.");
  }
  if (imagePaths.length > 500) {
    throw new Error("Visual scans support at most 500 PNG paths per request.");
  }
  const images = await Promise.all(imagePaths.map(async (imagePath, index) => {
    const resolved = path.resolve(imagePath);
    try {
      return analyzeImage(index + 1, resolved, await readFile(resolved));
    } catch (error: unknown) {
      throw new Error(`Cannot analyze ${resolved}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
  const warningCount = images.reduce((total, image) => total + image.findings.length, 0);
  return {
    schemaVersion: "1.0.0",
    domain: "slidex-visual",
    provider: "pngjs-local",
    imageCount: images.length,
    summary: { errorCount: 0, warningCount, infoCount: 0 },
    images
  };
}
