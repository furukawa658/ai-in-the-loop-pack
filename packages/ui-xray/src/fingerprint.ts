import type { UiRect } from "./types.js";

export function computeFingerprint(role: string, name: string, rect: UiRect): string {
  const input = `${role}:${name}:${Math.floor(rect.x / 16)}:${Math.floor(rect.y / 16)}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    const codePoint = input.codePointAt(index) ?? 0;
    if (codePoint > 0xffff) index += 1;
  }
  return hash.toString(16).padStart(8, "0");
}
