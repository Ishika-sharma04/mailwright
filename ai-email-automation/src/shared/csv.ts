/**
 * csv.ts — A small RFC 4180 CSV parser and writer.
 *
 * Handles quoted fields, escaped quotes (""), commas and newlines inside quotes,
 * CRLF line endings and a UTF-8 BOM (Excel adds one). Used by the server for
 * imports and exports; it never evaluates content, so it is safe for untrusted files.
 */
export interface ParsedCsv {
  headers: string[];
  rows: string[][];
}

export function parseCsv(input: string, maxRows = Infinity): ParsedCsv {
  const text = input.replace(/^﻿/, "");
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") inQuotes = true;
    else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      record.push(field);
      field = "";
      if (record.some((f) => f.trim() !== "")) records.push(record);
      record = [];
      if (records.length > maxRows) break; // +1 for header row
    } else field += ch;
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    if (record.some((f) => f.trim() !== "")) records.push(record);
  }
  const [headers = [], ...rows] = records;
  return { headers: headers.map((h) => h.trim()), rows };
}

/**
 * Escape a value for CSV export. Values starting with = + - @ are prefixed with
 * an apostrophe to prevent "CSV/formula injection" when the file is opened in Excel.
 */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n") + "\r\n";
}
