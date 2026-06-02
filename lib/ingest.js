/**
 * Upload ingestion: route cleaned rows into the in-memory store (PLAN.md §6f, §8).
 */
const path = require('path');
const fs = require('fs');
const { store } = require('./store');

const DATA_DIR = path.join(__dirname, '..', 'data');

function persistJson(filename, data) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, filename), JSON.stringify(data));
  } catch (e) {
    console.warn(`[persist] Could not save ${filename}:`, e.message);
  }
}
const { cleanRow, getField, sanitizeSheetErrors } = require('./reports');
const { parseFullReport } = require('./parseFile');
const { syncDspLookupFromStore } = require('./dspLookup');
const {
  normalizeMasterTable,
  nxnHelperFromInsertionOrderName,
  canonicalizeMasterUploadRow,
  syncMasterCampaignDatesFromPacingMap,
  mergePulledReportsIntoMaster,
  dedupeMasterRowsByCampaignName,
} = require('./masterJoin');
const { enrichPerformanceRows } = require('./performanceEnrich');
const { latestPacingByCampaign } = require('./campaigns');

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

/** Same DATE + ORDER ID must appear only once per batch and in store (last wins). */
function dedupePerformanceRows(rows) {
  const byKey = new Map();
  for (const r of rows) {
    byKey.set(perfKey(r), r);
  }
  return [...byKey.values()];
}

function reEnrichPerformanceIfAny() {
  if (!store.performanceData.length) return;
  store.performanceData = enrichPerformanceRows(store.performanceData, store.master, store.nxnMtdAP);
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

function isEmptyHelperCell(v) {
  if (v == null) return true;
  const s = String(v).trim();
  if (!s) return true;
  if (/^#N\/A$/i.test(s) || /^#VALUE!$/i.test(s)) return true;
  return false;
}

/**
 * Always normalize NXN Yesterday rows so Helper is column A (first key) and filled from MASTER when missing.
 * @param {Record<string, unknown>[]} rows
 * @param {Record<string, unknown>[]} masterRows
 */
function enrichNxnYesterdayRows(rows, masterRows) {
  const masterTable = normalizeMasterTable(masterRows || []);
  return rows.map((row) => {
    const ion = String(getField(row, 'insertion_order_name') ?? '').trim();
    const fromMaster = nxnHelperFromInsertionOrderName(ion, masterTable);
    let helper = getField(row, 'Helper');
    if (isEmptyHelperCell(helper) && fromMaster != null && String(fromMaster).trim() !== '') {
      helper = String(fromMaster).trim();
    } else if (isEmptyHelperCell(helper)) {
      helper = null;
    } else {
      helper = String(helper).trim();
    }
    const out = { Helper: helper };
    for (const k of Object.keys(row)) {
      if (k.toLowerCase() === 'helper') continue;
      out[k] = row[k];
    }
    return sanitizeSheetErrors(out);
  });
}

function reEnrichNxnYesterdayIfAny() {
  if (!store.nxnYesterday.length) return;
  store.nxnYesterday = enrichNxnYesterdayRows(store.nxnYesterday, store.master);
}

function refreshMasterFromPulledData() {
  const hasPacing = store.pacingData && store.pacingData.length > 0;
  const hasDsp = (store.rawDspLookup || store.dspLookup) && (store.rawDspLookup || store.dspLookup).length > 0;
  const hasPerf = store.performanceData && store.performanceData.length > 0;
  if (hasPacing || hasDsp || hasPerf) {
    const pacingMap = latestPacingByCampaign(store.pacingData);
    // Use rawDspLookup (original file rows) for name matching — syncDspLookupFromStore collapses these by ID
    const dspRowsForMerge = store.rawDspLookup && store.rawDspLookup.length
      ? store.rawDspLookup
      : store.dspLookup || [];
    store.master = mergePulledReportsIntoMaster(
      store.master,
      pacingMap,
      dspRowsForMerge,
      store.performanceData || [],
    );
  }
  runAfterMasterDataChanged(new Date().toISOString());
}

/**
 * After MASTER rows change (upload or editor): refresh derived data.
 * @param {string} uploadedAt ISO timestamp
 */
function runAfterMasterDataChanged(uploadedAt) {
  store.biweeklyUploadedAt.master = uploadedAt;
  reEnrichNxnYesterdayIfAny();
  reEnrichPerformanceIfAny();
  syncDspLookupFromStore();
  if (store.master.length && store.pacingData.length) {
    store.master = syncMasterCampaignDatesFromPacingMap(
      store.master,
      latestPacingByCampaign(store.pacingData),
    );
  }
}

/** @param {'PERFORMANCE'|'PACING'|string} reportType */
function processRowsForType(reportType, rows) {
  if (reportType === 'PERFORMANCE' || reportType === 'PACING') {
    return rows.map((r) => cleanRow(r, reportType));
  }
  if (reportType === 'DSP_LOOKUP') {
    return rows.map((r) => {
      const o = { ...r };
      const alt = o['DSP Campaign Name'];
      if (
        (o['DSP Name'] == null || String(o['DSP Name']).trim() === '') &&
        alt != null &&
        String(alt).trim() !== ''
      ) {
        o['DSP Name'] = alt;
      }
      return o;
    });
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
    const sample = (parsed.headers || []).slice(0, 12).join(', ');
    return {
      ok: false,
      error: `Could not detect report type from column headers. Headers found: [${sample}]`,
    };
  }

  const uploadedAt = new Date().toISOString();
  const uploadDate = uploadedAt.slice(0, 10);
  const rows = processRowsForType(parsed.reportType, parsed.rows);

  switch (parsed.reportType) {
    case 'PERFORMANCE': {
      const perfRows = dedupePerformanceRows(
        enrichPerformanceRows(rows, store.master, store.nxnMtdAP),
      );
      upsertPerformance(perfRows);
      refreshMasterFromPulledData();
      persistJson('cache-performance.json', store.performanceData);
      break;
    }
    case 'PACING':
      appendPacingData(rows, uploadDate);
      refreshMasterFromPulledData();
      persistJson('cache-pacing.json', store.pacingData);
      break;
    case 'AP_YTD':
      upsertNxnMtdAP(rows);
      syncDspLookupFromStore();
      refreshMasterFromPulledData();
      persistJson('cache-ap-ytd.json', store.nxnMtdAP);
      break;
    case 'AP_DAILY':
      store.apNaming = rows;
      break;
    case 'NXN_YESTERDAY':
      store.nxnYesterday = enrichNxnYesterdayRows(rows, store.master);
      break;
    case 'MASTER':
      store.master = dedupeMasterRowsByCampaignName(rows.map((r) => canonicalizeMasterUploadRow(r)));
      refreshMasterFromPulledData();
      persistJson('cache-master.json', store.master);
      break;
    case 'DSP_LOOKUP':
      store.dspLookup = rows;
      store.rawDspLookup = rows;  // preserve before syncDspLookupFromStore collapses by ID
      store.biweeklyUploadedAt.dspLookup = uploadedAt;
      refreshMasterFromPulledData();
      break;
    case 'CPM_BUDGETS':
      store.cpmBudgets = rows;
      store.biweeklyUploadedAt.cpmBudgets = uploadedAt;
      break;
    case 'AP_BUDGETS':
      store.apBudgets = rows;
      store.biweeklyUploadedAt.apBudgets = uploadedAt;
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

module.exports = { ingestReport, runAfterMasterDataChanged, refreshMasterFromPulledData };
