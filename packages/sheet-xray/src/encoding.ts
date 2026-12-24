export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    const shiftJis = new TextDecoder("shift_jis").decode(bytes);
    return shiftJis.includes("\uFFFD") ? new TextDecoder().decode(bytes) : shiftJis;
  }
}
