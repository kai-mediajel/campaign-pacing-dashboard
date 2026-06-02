/**
 * CSV / Excel parsing and report analysis (PLAN.md §6d).
 */
const path = require('path');
const { parse } = require('csv-parse/sync');
const XLSX = require('xlsx');
const { detectReportType, sanitizeSheetErrors } = require('./reports');

const EXT_CSV = new Set(['.csv']);
const EXT_XLSX = new Set(['.xlsx', '.xls']);

/**
 * @param {unknown[][]} rows
 * @returns {{ rows: unknown[][], skipped: boolean }}
 */
function skipMetadataIfPresent(rows) {
  if (!rows.length) return { rows, skipped: false };
  const first = rows[0];
  const cell0 = String(first[0] ?? '').trim();
  if (cell0.toLowerCase().startsWith('data range:')) {
    return { rows: rows.slice(1), skipped: true };
  }
  return { rows, skipped: false };
}

/**
 * @param {Buffer} buffer
 * @param {string} filename
 * @returns {{ ok: true, rows: unknown[][] } | { ok: false, error: string }}
 */
function parseBufferToRows(buffer, filename) {
  const ext = path.extname(filename).toLowerCase();

  try {
    if (EXT_CSV.has(ext)) {
      const text = buffer.toString('utf8');
      const rows = parse(text, {
        relax_column_count: true,
        skip_empty_lines: true,
        bom: true,
      });
      return { ok: true, rows };
    }

    if (EXT_XLSX.has(ext)) {
      const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
      const sheetName = wb.SheetNames[0];
      if (!sheetName) {
        return { ok: false, error: 'Excel file has no sheets.' };
      }
      const sheet = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
      return { ok: true, rows };
    }

    return { ok: false, error: `Unsupported file type: ${ext || '(none)'}. Use .csv, .xlsx, or .xls.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Failed to parse file: ${msg}` };
  }
}

/**
 * Parse upload buffer and detect report type from headers (after optional metadata row).
 * @param {Buffer} buffer
 * @param {string} filename
 */
function parseAndAnalyze(buffer, filename) {
  const parsed = parseBufferToRows(buffer, filename);
  if (!parsed.ok) return parsed;

  const { rows: rowsAfterMeta, skipped: skippedMetadata } = skipMetadataIfPresent(parsed.rows);
  if (!rowsAfterMeta.length) {
    return { ok: false, error: 'File is empty or only contains a metadata row.' };
  }

  const headerRow = rowsAfterMeta[0].map((c) => (c != null ? String(c).trim() : ''));
  const dataRows = rowsAfterMeta.slice(1);
  const reportType = detectReportType(headerRow, filename);

  return {
    ok: true,
    format: path.extname(filename).toLowerCase() || 'unknown',
    skippedMetadata,
    headers: headerRow,
    rowCount: dataRows.length,
    columnCount: headerRow.length,
    reportType,
  };
}

/**
 * Full parse: header row + data rows as objects (with sheet-error sanitization).
 * @param {Buffer} buffer
 * @param {string} filename
 */
function parseFullReport(buffer, filename) {
  const parsed = parseBufferToRows(buffer, filename);
  if (!parsed.ok) return parsed;

  const { rows: rowsAfterMeta, skipped: skippedMetadata } = skipMetadataIfPresent(parsed.rows);
  if (!rowsAfterMeta.length) {
    return { ok: false, error: 'File is empty or only contains a metadata row.' };
  }

  const headerRow = rowsAfterMeta[0].map((c) => (c != null ? String(c).trim() : ''));
  const dataRows = rowsAfterMeta.slice(1);
  const reportType = detectReportType(headerRow, filename);

  const rows = dataRows.map((row) => {
    const o = {};
    headerRow.forEach((h, i) => {
      const key = h !== '' ? h : `__col${i}`;
      o[key] = row[i];
    });
    return sanitizeSheetErrors(o);
  });

  return {
    ok: true,
    format: path.extname(filename).toLowerCase() || 'unknown',
    skippedMetadata,
    headers: headerRow,
    rowCount: rows.length,
    columnCount: headerRow.length,
    reportType,
    rows,
  };
}

module.exports = {
  parseBufferToRows,
  skipMetadataIfPresent,
  parseAndAnalyze,
  parseFullReport,
};
