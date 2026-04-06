/**
 * Upload ingestion: route cleaned rows into the in-memory store (PLAN.md §6f, §8).
 */
const path = require('path');
const { store } = require('./store');
const { cleanRow, getField } = require('./reports');
const { parseFullReport } = require('./parseFile');

function perfKey(r) {
  const d = getField(r, 'DATE');
  const id = getField(r, 'ORDER ID');
  return `${d}||${id}`;
}

function nxnMtdKey(r) {
  const dd = getField(r, 'data_date');
  const io = getField(r, 'insertion_order_id');
  const li = getField(r, 'line_item_id');
  return `${dd}||${io}||${li}`;
}

function upsertPerformance(newRows) {
  const existing = new Map(store.performanceData.map((r) => [perfKey(r), r]));
  newRows.forEach((r) => existing.set(perfKey(r), r));
  store.performanceData = [...existing.values()];
}

function appendPacingData(newRows, uploadDate) {
  newRows.forEach((r) => {
    r.dateAdded = uploadDate;
  });
  store.pacingData.push(...newRows);
}

function upsertNxnMtdAP(newRows) {
  const existing = new Map(store.nxnMtdAP.map((r) => [nxnMtdKey(r), r]));
  newRows.forEach((r) => existing.set(nxnMtdKey(r), r));
  store.nxnMtdAP = [...existing.values()];
}

/** @param {'PERFORMANCE'|'PACING'|string} reportType */
function processRowsForType(reportType, rows) {
  if (reportType === 'PERFORMANCE' || reportType === 'PACING') {
    return rows.map((r) => cleanRow(r, reportType));
  }
  return rows;
}

/**
 * @param {Buffer} buffer
 * @param {string} originalname
 * @returns {object}
 */
function ingestReport(buffer, originalname) {
  const ext = path.extname(originalname).toLowerCase();
  if (ext === '.json') {
    return ingestLegacyJson(buffer, originalname);
  }

  const parsed = parseFullReport(buffer, originalname);
  if (!parsed.ok) return parsed;
  if (!parsed.reportType) {
    return { ok: false, error: 'Could not detect report type from column headers.' };
  }

  const uploadedAt = new Date().toISOString();
  const uploadDate = uploadedAt.slice(0, 10);
  const rows = processRowsForType(parsed.reportType, parsed.rows);

  switch (parsed.reportType) {
    case 'PERFORMANCE':
      upsertPerformance(rows);
      break;
    case 'PACING':
      appendPacingData(rows, uploadDate);
      break;
    case 'AP_YTD':
      upsertNxnMtdAP(rows);
      break;
    case 'AP_DAILY':
      store.apNaming = rows;
      break;
    case 'NXN_YESTERDAY':
      store.nxnYesterday = rows;
      break;
    case 'MASTER':
      store.master = rows;
      store.biweeklyUploadedAt.master = uploadedAt;
      break;
    case 'DSP_LOOKUP':
      store.dspLookup = rows;
      store.biweeklyUploadedAt.dspLookup = uploadedAt;
      break;
    case 'CAMPAIGN_DATES':
      store.campaignDates = rows;
      store.biweeklyUploadedAt.campaignDates = uploadedAt;
      break;
    default:
      return { ok: false, error: `Unhandled report type: ${parsed.reportType}` };
  }

  store.uploadLog.push({
    filename: originalname,
    type: parsed.reportType,
    uploadedAt,
    rowCount: rows.length,
    status: 'ok',
  });

  return {
    ok: true,
    reportType: parsed.reportType,
    rowCount: rows.length,
    uploadedAt,
  };
}

function ingestLegacyJson(buffer, originalname) {
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch {
    return { ok: false, error: 'Invalid JSON file.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Legacy JSON must be a single object (campaign performance export).' };
  }

  const uploadedAt = new Date().toISOString();
  store.uploadLog.push({
    filename: originalname,
    type: 'LEGACY_JSON',
    uploadedAt,
    rowCount: 1,
    status: 'ok',
  });

  return {
    ok: true,
    reportType: 'LEGACY_JSON',
    rowCount: 1,
    uploadedAt,
    legacyJson: parsed,
  };
}

module.exports = { ingestReport };
