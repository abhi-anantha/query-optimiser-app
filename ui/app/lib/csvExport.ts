// Round 3 (2026-11-02) — a small CSV export for the Explore table (replaces Strato's built-in
// DataTable download there). RFC 4180: fields are quoted when they hold a comma, a quote, CR
// or LF, quotes are doubled, records end with CRLF. UTF-8 with a BOM so Excel opens it
// cleanly. Like Strato's own export (core/utils/download.js escapeForCSV), a text field that
// starts with = + - @ or a tab / CR gets a leading ' so a spreadsheet never runs it as a
// formula. Numbers are written as plain numbers.

export type CsvValue = string | number | null | undefined;

/** U+FEFF, so Excel reads the file as UTF-8. */
const UTF8_BOM = String.fromCharCode(0xfeff);
const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

export function csvField(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Header + rows as one RFC 4180 document (CRLF line ends), starting with a UTF-8 BOM. */
export function toCsv(header: readonly string[], rows: ReadonlyArray<readonly CsvValue[]>): string {
  const lines = [header.map(csvField).join(","), ...rows.map((row) => row.map(csvField).join(","))];
  return `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
}

/** "2026-10-19T1230Z": a window bound for a file name (UTC, no ":"); the raw text if unparseable. */
export function fileNameTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.replace(/[^0-9A-Za-z-]/g, "");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(
    date.getUTCMinutes()
  )}Z`;
}

/** Saves `csv` as `fileName`, the same way Strato's DataTable download does (an object URL
 * on a hidden anchor; Firefox and Safari get no `download` attribute, as there). */
export function downloadCsv(csv: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const anchor = window.document.createElement("a");
  anchor.style.display = "none";
  anchor.href = url;
  anchor.target = "_blank";
  const ua = window.navigator.userAgent;
  const isFirefox = /firefox/i.test(ua);
  const isSafari = /^((?!chrome|android).)*safari/i.test(ua);
  if (!isFirefox && !isSafari) anchor.download = fileName;
  window.document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
