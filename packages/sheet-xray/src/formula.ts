function columnNumber(letters: string): number {
  let result = 0;
  for (const char of letters.toUpperCase()) result = result * 26 + char.charCodeAt(0) - 64;
  return result;
}

export function normalizeFormulaToR1C1(formula: string, currentColumn: number, currentRow: number): string {
  return formula.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)/gi, (_match, columnFixed: string, letters: string, rowFixed: string, rowText: string) => {
    const targetColumn = columnNumber(letters);
    const targetRow = Number(rowText);
    const column = columnFixed
      ? `C${targetColumn}`
      : targetColumn === currentColumn
        ? "C"
        : `C[${targetColumn - currentColumn}]`;
    const row = rowFixed
      ? `R${targetRow}`
      : targetRow === currentRow
        ? "R"
        : `R[${targetRow - currentRow}]`;
    return `${row}${column}`;
  });
}
