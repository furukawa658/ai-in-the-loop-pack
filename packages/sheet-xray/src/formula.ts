const MAX_COLUMN = 16_384;
const MAX_ROW = 1_048_576;

// Strings, error literals, quoted names, brackets, words, then any single character.
const TOKEN = /"(?:[^"]|"")*"?|#(?:REF!|NAME\?|VALUE!|DIV\/0!|N\/A|NUM!|SPILL!|CALC!|NULL!)|'(?:[^']|'')*'|\[(?:[^[\]]|\[[^[\]]*\])*\]|[^\s!"#'()*+,\-/:;<=>@[\]^&%{}|~]+|[\s\S]/g;
const WORD = /^[^\s!"#'()*+,\-/:;<=>@[\]^&%{}|~]+$/;

export interface FormulaPoint {
  index: number;
  length: number;
  column?: number;
  row?: number;
  columnFixed: boolean;
  rowFixed: boolean;
}

export interface FormulaReference {
  text: string;
  sheets: string[];
  external: boolean;
  points: FormulaPoint[];
}

function columnNumber(letters: string): number {
  let result = 0;
  for (const char of letters.toUpperCase()) result = result * 26 + char.charCodeAt(0) - 64;
  return result;
}

function columnLetters(index: number): string {
  let result = "";
  let value = index;
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + value % 26) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function parsePoint(word: string, index: number): FormulaPoint | undefined {
  const match = /^(?:(\$?)([A-Za-z]{1,3}))?(?:(\$?)([1-9]\d{0,6}))?$/.exec(word);
  if (!match || (!match[2] && !match[4])) return undefined;
  const column = match[2] ? columnNumber(match[2]) : undefined;
  const row = match[4] ? Number(match[4]) : undefined;
  if ((column ?? 1) > MAX_COLUMN || (row ?? 1) > MAX_ROW) return undefined;
  // "$5" matches the row group only, so its "$" lands in match[3].
  return { index, length: word.length, column, row, columnFixed: match[1] === "$", rowFixed: match[3] === "$" };
}

export function parseFormulaReferences(formula: string): FormulaReference[] {
  const tokens = [...formula.matchAll(TOKEN)].map((match) => ({ text: match[0], index: match.index }));
  const text = (position: number): string => tokens[position]?.text ?? "";
  const isWord = (position: number): boolean => WORD.test(text(position));
  const references: FormulaReference[] = [];

  // Reads the address at `position` and returns the next unread token position.
  const address = (position: number, start: number, sheets: string[], external: boolean): number => {
    const qualified = sheets.length > 0 || external;
    const first = isWord(position) ? parsePoint(text(position), tokens[position]!.index) : undefined;
    const emit = (points: FormulaPoint[], last: number): number => {
      const end = tokens[last]!.index + tokens[last]!.text.length;
      references.push({ text: formula.slice(tokens[start]!.index, end), sheets, external, points });
      return last + 1;
    };
    if (first && text(position + 1) === ":" && isWord(position + 2) && !["!", "("].includes(text(position + 3))) {
      const second = parsePoint(text(position + 2), tokens[position + 2]!.index);
      if (second && (first.column === undefined) === (second.column === undefined)
        && (first.row === undefined) === (second.row === undefined)) {
        return emit([first, second], position + 2);
      }
    }
    if (first?.column !== undefined && first.row !== undefined) return emit([first], position);
    return qualified ? emit([], position - 1) : position + 1;
  };

  let position = 0;
  while (position < tokens.length) {
    const token = text(position);
    if (token.startsWith("'") && text(position + 1) === "!") {
      const inner = token.slice(1, -1).replace(/''/g, "'");
      const external = inner.includes("]");
      position = address(position + 2, position, external ? [] : inner.split(":"), external);
    } else if (token.startsWith("[") && isWord(position + 1) && text(position + 2) === "!") {
      position = address(position + 3, position, [], true);
    } else if (token.startsWith("[") && text(position + 1) === "!") {
      position += 3;
    } else if (isWord(position)) {
      if (text(position + 1) === "!") {
        position = address(position + 2, position, [token], false);
      } else if (text(position + 1) === ":" && isWord(position + 2) && text(position + 3) === "!" && !parsePoint(token, 0)) {
        position = address(position + 4, position, [token, text(position + 2)], false);
      } else if (text(position + 1) === "(" || text(position + 1).startsWith("[")) {
        position += 1;
      } else {
        position = address(position, position, [], false);
      }
    } else {
      position += 1;
    }
  }
  return references;
}

function rewritePoints(formula: string, render: (point: FormulaPoint) => string): string {
  let result = "";
  let cursor = 0;
  for (const point of parseFormulaReferences(formula).flatMap((reference) => reference.points)) {
    result += formula.slice(cursor, point.index) + render(point);
    cursor = point.index + point.length;
  }
  return result + formula.slice(cursor);
}

/** Translates a shared formula to a cell offset from its master, wrapping at sheet bounds as Excel does. */
export function shiftFormula(formula: string, rowDelta: number, columnDelta: number): string {
  const wrap = (value: number, limit: number): number => ((value - 1) % limit + limit) % limit + 1;
  return rewritePoints(formula, (point) => {
    const column = point.column === undefined
      ? ""
      : point.columnFixed ? `$${columnLetters(point.column)}` : columnLetters(wrap(point.column + columnDelta, MAX_COLUMN));
    const row = point.row === undefined
      ? ""
      : point.rowFixed ? `$${point.row}` : String(wrap(point.row + rowDelta, MAX_ROW));
    return `${column}${row}`;
  });
}

export function normalizeFormulaToR1C1(formula: string, currentColumn: number, currentRow: number): string {
  const part = (axis: "R" | "C", target: number | undefined, fixed: boolean, current: number): string => {
    if (target === undefined) return "";
    if (fixed) return `${axis}${target}`;
    return target === current ? axis : `${axis}[${target - current}]`;
  };
  return rewritePoints(formula, (point) =>
    part("R", point.row, point.rowFixed, currentRow) + part("C", point.column, point.columnFixed, currentColumn));
}
