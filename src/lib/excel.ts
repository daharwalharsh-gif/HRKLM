import * as XLSX from "xlsx";

export type SheetRow = Record<string, string | number | boolean | null | undefined>;

/** Download one or more sheets as an .xlsx workbook. */
export function exportExcel(filename: string, sheets: { name: string; rows: SheetRow[] }[]) {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws = XLSX.utils.json_to_sheet(s.rows.length ? s.rows : [{ Info: "No records" }]);
    const headers = Object.keys(s.rows[0] ?? { Info: "" });
    ws["!cols"] = headers.map((h) => ({ wch: Math.min(48, Math.max(10, h.length + 2, ...s.rows.slice(0, 200).map((r) => String(r[h] ?? "").length + 1))) }));
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31).replace(/[\\/?*[\]:]/g, "-"));
  }
  XLSX.writeFile(wb, filename.endsWith(".xlsx") ? filename : `${filename}.xlsx`, { compression: true });
}

export interface ParsedSheet {
  sheet: string;
  headers: string[];
  rows: Record<string, string>[];
}

/** Read the first sheet (or a named one) as header-keyed text rows. Blank rows are dropped. */
export async function readExcel(file: Blob, sheetName?: string): Promise<ParsedSheet> {
  const buf = await file.arrayBuffer();
  return parseWorkbook(buf, sheetName);
}

export function parseWorkbook(buf: ArrayBuffer | Uint8Array, sheetName?: string): ParsedSheet {
  const wb = XLSX.read(buf, { type: "array", cellDates: false });
  const name = sheetName && wb.SheetNames.includes(sheetName) ? sheetName : wb.SheetNames[0];
  const ws = wb.Sheets[name];
  const matrix = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, defval: "", raw: false, blankrows: false });
  // Header row = first row with at least 2 non-empty cells.
  const hIdx = matrix.findIndex((r) => r.filter((c) => String(c).trim()).length >= 2);
  if (hIdx < 0) return { sheet: name, headers: [], rows: [] };
  const headers = matrix[hIdx].map((h, i) => String(h).replace(/\s+/g, " ").trim() || `Column ${i + 1}`);
  const rows: Record<string, string>[] = [];
  for (const r of matrix.slice(hIdx + 1)) {
    if (!r.some((c) => String(c).trim())) continue;
    const o: Record<string, string> = {};
    headers.forEach((h, i) => (o[h] = String(r[i] ?? "").trim()));
    rows.push(o);
  }
  return { sheet: name, headers, rows };
}
