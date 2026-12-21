export interface BoundingBox { x: number; y: number; width: number; height: number }
export interface OcrWord { text: string; bbox: BoundingBox }
export interface TermCorrection {
  original: string;
  corrected: string;
  distance: number;
  bbox: BoundingBox;
  source_file: string;
  line_number: number;
}
export interface GlossaryEntry {
  term: string;
  category: string;
  source_file: string;
  line_number: number;
  snippet: string;
}
export interface TableWarning { code: string; message: string; bbox: BoundingBox }
export interface SensitiveMatch { kind: string; text: string; bbox: BoundingBox }
export interface NativeScanReport {
  file: string;
  page_number: number | null;
  total_pages: number | null;
  engine: string;
  language: string;
  raw_text: string;
  corrected_text: string;
  markdown: string;
  words: OcrWord[];
  corrections: TermCorrection[];
  context_annotations: GlossaryEntry[];
  table_warnings: TableWarning[];
  sensitive_matches: SensitiveMatch[];
}
