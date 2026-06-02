/**
 * MASTER CAMPAIGN ID JOIN LOOKUP — normalization and resolution (PLAN.md §4).
 */
const { getField, normalizeHeaderKey } = require('./reports');
const {
  pacingCampaignStatusFromPacingRow,
  pacingStatusIsLiveOrPausedForMaster,
} = require('./pacingStatus');

/**
 * Find value by flexible header match on row keys.
 * @param {Record<string, unknown>} row
 * @param {string[]} patterns
 */
function pickCol(row, patterns) {
  const keys = Object.keys(row);
  const byNorm = new Map();
  for (const k of keys) {
    const nk = normalizeHeaderKey(k);
    if (!byNorm.has(nk)) byNorm.set(nk, k);
  }
  for (const p of patterns) {
    const orig = byNorm.get(normalizeHeaderKey(p));
    if (orig != null) return row[orig];
  }
  for (const p of patterns) {
    const pl = normalizeHeaderKey(p);
    const inc = keys.find((k) => normalizeHeaderKey(k).includes(pl));
    if (inc != null) return row[inc];
  }
  return null;
}

/** Normalize spreadsheet header variants to the names used in the dashboard / DEFAULT_MASTER_HEADERS. */
const MASTER_HEADER_ALIASES = {
  'dashboard campaign names': 'Dashboard Campaign Names',
  'dsp insertion order names': 'DSP Insertion Order Names',
  'dashboard campaign id': 'Dashboard Campaign ID',
  'campaign order id': 'Dashboard Campaign ID',
  'dsp insertion order id': 'DSP Insertion Order ID',
  'campaign start date': 'Campaign Start Date',
  'campaign end date': 'Campaign End Date',
  'campaign type': 'Campaign Type',
  notes: 'Notes',
};

/**
 * Merge alias / oddly spaced column names into canonical MASTER keys so one column is "Dashboard Campaign ID".
 * @param {Record<string, unknown>} row
 * @returns {Record<string, unknown>}
 */
function canonicalizeMasterUploadRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const out = /** @type {Record<string, unknown>} */ ({});
  for (const [k, v] of Object.entries(row)) {
    const nk = normalizeHeaderKey(k);
    const canon = MASTER_HEADER_ALIASES[nk];
    if (!canon) continue;
    if (out[canon] == null || out[canon] === '') out[canon] = v;
  }
  for (const [k, v] of Object.entries(row)) {
    const nk = normalizeHeaderKey(k);
    if (MASTER_HEADER_ALIASES[nk]) continue;
    out[k] = v;
  }
  return out;
}

/** Same header resolution as campaigns.js pacing date helpers (Pacing CSV columns for flight dates). */
function pacingReportFlightStart(pacingRow) {
  return pickCol(pacingRow, ['Start Date', 'startDate', 'Start date', 'Start Date (CLEAN)']);
}

function pacingReportFlightEnd(pacingRow) {
  return pickCol(pacingRow, ['endDate', 'End Date', 'End date', 'End Date (CLEAN)']);
}

function cellHasText(v) {
  return v != null && String(v).trim() !== '';
}

/**
 * Combine duplicate MASTER rows: fill empty cells from later rows (order preserved by first row).
 * @param {Record<string, unknown>} primary
 * @param {Record<string, unknown>} secondary
 */
function mergeMasterRowsForSameCampaign(primary, secondary) {
  const out = { ...primary };
  for (const [k, bv] of Object.entries(secondary)) {
    const av = out[k];
    if (!cellHasText(av) && cellHasText(bv)) out[k] = bv;
  }
  return canonicalizeMasterUploadRow(out);
}

/**
 * One row per Dashboard Campaign Names (case-insensitive). Empty campaign names are kept in order, not merged.
 * Later duplicate rows fill gaps in the first row.
 * @param {Record<string, unknown>[]} rows
 * @returns {Record<string, unknown>[]}
 */
function dedupeMasterRowsByCampaignName(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return rows || [];
  /** @type {Map<string, Record<string, unknown>>} */
  const merged = new Map();
  /** @type {string[]} */
  const keyOrder = [];
  /** @type {Record<string, unknown>[]} */
  const blanks = [];

  for (const row of rows) {
    const name = String(pickCol(row, ['Dashboard Campaign Names']) ?? '').trim();
    if (!name) {
      blanks.push({ ...row });
      continue;
    }
    const key = name.toLowerCase();
    if (!merged.has(key)) {
      merged.set(key, { ...row });
      keyOrder.push(key);
    } else {
      merged.set(key, mergeMasterRowsForSameCampaign(merged.get(key), row));
    }
  }

  const out = keyOrder.map((k) => canonicalizeMasterUploadRow(merged.get(k)));
  for (const b of blanks) {
    out.push(canonicalizeMasterUploadRow(b));
  }
  return out;
}

/**
 * Set MASTER `Campaign Start Date` / `Campaign End Date` from latest Pacing row keyed by Dashboard Campaign Names.
 * @param {Record<string, unknown>[]} masterRows
 * @param {Map<string, Record<string, unknown>>} pacingByCampaignName from latestPacingByCampaign()
 */
function syncMasterCampaignDatesFromPacingMap(masterRows, pacingByCampaignName) {
  if (!Array.isArray(masterRows) || !masterRows.length || !pacingByCampaignName || pacingByCampaignName.size === 0) {
    return masterRows;
  }
  return masterRows.map((row) => {
    const dashName = String(pickCol(row, ['Dashboard Campaign Names']) ?? '').trim();
    if (!dashName) return row;
    const p = pacingByCampaignName.get(dashName);
    if (!p) return row;
    const start = pacingReportFlightStart(p);
    const end = pacingReportFlightEnd(p);
    if (
      (start == null || String(start).trim() === '') &&
      (end == null || String(end).trim() === '')
    ) {
      return row;
    }
    const out = { ...row };
    if (start != null && String(start).trim() !== '') out['Campaign Start Date'] = start;
    if (end != null && String(end).trim() !== '') out['Campaign End Date'] = end;
    return out;
  });
}

/**
 * @param {Record<string, unknown>} r raw MASTER row
 */
function normalizeMasterRow(r) {
  return {
    dashboardName: String(pickCol(r, ['Dashboard Campaign Names']) ?? '').trim(),
    dspName: String(pickCol(r, ['DSP Insertion Order Names']) ?? '').trim(),
    dashboardCampaignId: String(
      pickCol(r, ['Dashboard Campaign ID', 'Campaign Order ID']) ?? '',
    ).trim(),
    dspInsertionOrderId: String(pickCol(r, ['DSP Insertion Order ID']) ?? '').trim(),
    campaignType: String(pickCol(r, ['Campaign Type']) ?? '').trim(),
    campaignStartDate: pickCol(r, ['Campaign Start Date']),
    campaignEndDate: pickCol(r, ['Campaign End Date']),
    notes: pickCol(r, ['Notes']),
  };
}

/**
 * @param {Record<string, unknown>[]} masterRows
 */
function normalizeMasterTable(masterRows) {
  return masterRows.map(normalizeMasterRow).filter((r) => r.dashboardName || r.dspName);
}

/**
 * @param {string} campaignName
 * @param {ReturnType<normalizeMasterRow>[]} masterTable
 */
function resolveIDs(campaignName, masterTable) {
  const name = String(campaignName || '').trim();
  if (!name) return null;
  let row = masterTable.find((r) => r.dashboardName === name);
  if (!row) row = masterTable.find((r) => r.dspName === name);
  if (!row) return null;
  return {
    nxnId: row.dspInsertionOrderId || null,
    dashId: row.dashboardCampaignId || null,
    type: row.campaignType || 'unknown',
  };
}

/**
 * @param {string} dashId
 * @param {ReturnType<normalizeMasterRow>[]} masterTable
 */
function resolveByDashId(dashId, masterTable) {
  const id = String(dashId || '').trim();
  if (!id) return null;
  return masterTable.find((r) => r.dashboardCampaignId === id) || null;
}

/**
 * @param {string|number} nxnId
 * @param {ReturnType<normalizeMasterRow>[]} masterTable
 */
function resolveByNxnId(nxnId, masterTable) {
  const id = String(nxnId ?? '').trim();
  if (!id) return null;
  return masterTable.find((r) => r.dspInsertionOrderId === id) || null;
}

/**
 * Performance row: B = ORDER ID (Dashboard Campaign ID). Mirrors:
 * Campaign Type = VLOOKUP(B, MASTER C:E, 3, FALSE)
 * Helper (NXN ID) = VLOOKUP(B, MASTER C:D, 2, FALSE)
 * Notes from same MASTER row.
 * @param {string|null|undefined} orderId Dashboard ORDER ID
 * @param {ReturnType<normalizeMasterRow>[]} masterTable
 */
function resolvePerformanceFromMaster(orderId, masterTable) {
  const id = String(orderId ?? '').trim();
  if (!id) return { campaignType: null, nxnId: null, notes: null };
  const row = masterTable.find((m) => m.dashboardCampaignId === id);
  if (!row) return { campaignType: null, nxnId: null, notes: null };
  const n = row.notes;
  return {
    campaignType: row.campaignType || null,
    nxnId: row.dspInsertionOrderId || null,
    notes: n != null && n !== '' ? String(n) : null,
  };
}

/**
 * Pacing row: D7 = Campaign name. Mirrors:
 * "Helper (NXN ID Key)" = VLOOKUP(D7, MASTER!A:D, 4, FALSE)
 * "Helper (Dashboard Campaign ID Key)" = INDEX(C:C, MATCH(D7, MASTER!A:A, 0))
 * Prefer exact Dashboard name (column A); fall back to resolveIDs (DSP name).
 * @param {string} campaignName
 * @param {ReturnType<normalizeMasterRow>[]} masterTable
 */
function helperKeysFromMaster(campaignName, masterTable) {
  const name = String(campaignName || '').trim();
  if (!name) return { nxnId: null, dashId: null };
  const strict = masterTable.find((m) => m.dashboardName === name);
  if (strict) {
    return {
      nxnId: strict.dspInsertionOrderId || null,
      dashId: strict.dashboardCampaignId || null,
    };
  }
  const loose = resolveIDs(name, masterTable);
  return {
    nxnId: loose?.nxnId ?? null,
    dashId: loose?.dashId ?? null,
  };
}

/**
 * NXN Yesterday: Helper = VLOOKUP(E2, MASTER!B:D, 3, FALSE) — match insertion_order_name in column B first.
 * @param {string} insertionOrderName
 * @param {ReturnType<normalizeMasterRow>[]} masterTable
 */
function nxnHelperFromInsertionOrderName(insertionOrderName, masterTable) {
  const name = String(insertionOrderName || '').trim();
  if (!name) return null;
  const byDsp = masterTable.find((m) => m.dspName === name);
  if (byDsp) return byDsp.dspInsertionOrderId || null;
  const byDash = masterTable.find((m) => m.dashboardName === name);
  if (byDash) return byDash.dspInsertionOrderId || null;
  return null;
}

/**
 * Extract the first contiguous numeric segment from a campaign name prefix.
 * e.g. "2001561/2001703: SM: Sol Flower" → "2001561"
 *      "2001367: HRB: District Cannabis" → "2001367"
 * @param {string} name
 * @returns {string|null}
 */
function extractFirstCampaignNumericId(name) {
  const m = String(name || '').match(/^(\d+)/);
  return m ? m[1] : null;
}

/**
 * Latest ORDER ID (Dashboard Campaign ID) per performance campaign label (by newest DATE string).
 * Returns two lookup maps:
 *   byName   — lowercased full campaign name → ORDER ID (exact match)
 *   byFirstId — first numeric campaign ID extracted from name → ORDER ID (fallback match)
 *
 * The byFirstId fallback handles the common case where Pacing names have a single numeric prefix
 * ("2001561: SM: …") while Performance names have a multi-id prefix ("2001561/2001703: SM: …").
 *
 * @param {Record<string, unknown>[]} performanceRows
 * @returns {{ byName: Map<string, string>, byFirstId: Map<string, string> }}
 */
function buildPerformanceOrderIdByCampaignMap(performanceRows) {
  /** @type {Map<string, { ts: string, oid: string }>} */
  const best = new Map();
  /** @type {Map<string, { ts: string, oid: string }>} */
  const bestById = new Map();

  for (const pr of performanceRows || []) {
    const camp = String(
      getField(pr, 'CAMPAIGN ORDER NAME') ??
        getField(pr, 'ORDER NAME') ??
        getField(pr, 'CAMPAIGN') ??
        getField(pr, 'Campaign Name') ??
        '',
    ).trim();
    if (!camp) continue;
    const oid = String(getField(pr, 'ORDER ID') ?? '').trim();
    if (!oid) continue;
    const dateStr = String(getField(pr, 'DATE') ?? getField(pr, 'Date') ?? '');

    const k = camp.toLowerCase();
    const prev = best.get(k);
    if (!prev || dateStr > prev.ts) best.set(k, { ts: dateStr, oid });

    const firstId = extractFirstCampaignNumericId(camp);
    if (firstId) {
      const prevById = bestById.get(firstId);
      if (!prevById || dateStr > prevById.ts) bestById.set(firstId, { ts: dateStr, oid });
    }
  }

  const byName = new Map();
  for (const [k, v] of best) byName.set(k, v.oid);

  const byFirstId = new Map();
  for (const [k, v] of bestById) byFirstId.set(k, v.oid);

  return { byName, byFirstId };
}

/**
 * Normalize a campaign name to its "core" for fuzzy matching:
 *   - strip optional numeric ID prefix(es) e.g. "2001881: " or "2001881/2001703: "
 *   - strip trailing date (YYMMDD / YYYYMMDD) e.g. "-260306"
 *   - strip trailing channel-type marker e.g. "-DIS", "-AP", "-CPM"
 *   - strip trailing date again in case it sat before the channel marker
 * Result is lowercased and trimmed.
 * @param {string} name
 * @returns {string}
 */
function normalizeCampaignNameForFuzzyMatch(name) {
  let s = String(name || '').trim();
  s = s.replace(/^\d+(?:\/\d+)*:\s*/, '');           // "2001881: " or "2001881/2001703: "
  s = s.replace(/-\d{6,8}$/, '');                     // trailing date e.g. "-260306"
  s = s.replace(/[-_](DIS|AP|CPM|OTT|CTV|SEM|SEO)$/i, ''); // trailing channel type
  s = s.replace(/-\d{6,8}$/, '');                     // date that was before channel marker
  return s.trim().toLowerCase();
}

function findDspLookupRowForCampaign(campLower, dspLookupRows) {
  // Pass 1: exact match
  for (const r of dspLookupRows || []) {
    const d = String(getField(r, 'Dashboard Campaign Names') ?? '').trim().toLowerCase();
    const s = String(
      getField(r, 'DSP Insertion Order Names') ??
      getField(r, 'insertion_order_name') ??
      getField(r, 'DSP Name') ??
      getField(r, 'DSP Campaign Name') ??
      ''
    ).trim().toLowerCase();
    if (d === campLower || s === campLower) return r;
  }

  // Pass 2: fuzzy match — normalize both sides by stripping date/channel suffix and numeric prefix,
  // then check if the shorter normalized core is contained in the longer.
  // e.g. "hrb: kraken kratom" (DSP) found inside "hrb: kraken kratom-awareness" (Dashboard)
  const campNorm = normalizeCampaignNameForFuzzyMatch(campLower);
  if (campNorm.length < 8) return null; // too short for a safe fuzzy match

  for (const r of dspLookupRows || []) {
    const rawName = String(
      getField(r, 'insertion_order_name') ??
      getField(r, 'DSP Insertion Order Names') ??
      getField(r, 'DSP Name') ??
      getField(r, 'DSP Campaign Name') ??
      ''
    ).trim();
    if (!rawName) continue;
    const sNorm = normalizeCampaignNameForFuzzyMatch(rawName);
    if (sNorm.length < 8) continue;

    const shorter = campNorm.length <= sNorm.length ? campNorm : sNorm;
    const longer  = campNorm.length <= sNorm.length ? sNorm   : campNorm;
    // Require the shorter core to be at least 50% of the longer's length to avoid false positives
    if (shorter.length / longer.length >= 0.5 && longer.includes(shorter)) return r;
  }

  return null;
}

function setMasterFieldIfEmpty(row, key, val) {
  if (val == null || String(val).trim() === '') return;
  const cur = row[key];
  if (cur == null || String(cur).trim() === '') row[key] = val;
}

/**
 * Build/update MASTER rows from latest Pacing (names + flight dates), DSP lookup, and Performance (ORDER ID).
 * Fills only empty cells so manual MASTER uploads keep user edits. Rows not in pacing/DSP seeds are kept.
 *
 * @param {Record<string, unknown>[]} existingMaster
 * @param {Map<string, Record<string, unknown>>} pacingByCampaignName from latestPacingByCampaign()
 * @param {Record<string, unknown>[]} dspLookupRows store.dspLookup
 * @param {Record<string, unknown>[]} performanceRows store.performanceData
 */
function mergePulledReportsIntoMaster(existingMaster, pacingByCampaignName, dspLookupRows, performanceRows) {
  const perfMaps = buildPerformanceOrderIdByCampaignMap(performanceRows);
  /** @type {Map<string, Record<string, unknown>>} */
  const existingByName = new Map();
  for (const row of existingMaster || []) {
    const name = String(pickCol(row, ['Dashboard Campaign Names']) ?? '').trim().toLowerCase();
    if (name) existingByName.set(name, { ...row });
  }

  /** @type {Set<string>} */
  const seeds = new Set();
  if (pacingByCampaignName && pacingByCampaignName.size > 0) {
    for (const [k, prow] of pacingByCampaignName.entries()) {
      const st = pacingCampaignStatusFromPacingRow(prow);
      if (st && !pacingStatusIsLiveOrPausedForMaster(st)) continue;
      seeds.add(k.trim().toLowerCase());
    }
  }
  if (seeds.size === 0 && dspLookupRows && dspLookupRows.length) {
    for (const r of dspLookupRows) {
      const d = String(getField(r, 'Dashboard Campaign Names') ?? '').trim();
      const s = String(
        getField(r, 'DSP Insertion Order Names') ??
        getField(r, 'insertion_order_name') ??
        getField(r, 'DSP Name') ??
        getField(r, 'DSP Campaign Name') ??
        ''
      ).trim();
      const label = d || s;
      if (label) seeds.add(label.toLowerCase());
    }
  }
  if (seeds.size === 0 && performanceRows && performanceRows.length) {
    for (const pr of performanceRows) {
      const camp = String(
        getField(pr, 'CAMPAIGN') ??
          getField(pr, 'Campaign') ??
          getField(pr, 'Campaign Name') ??
          '',
      ).trim();
      if (camp) seeds.add(camp.toLowerCase());
    }
  }

  if (seeds.size === 0) {
    return dedupeMasterRowsByCampaignName(existingMaster || []);
  }

  function displayNameForSeed(campLower) {
    if (pacingByCampaignName) {
      for (const [k] of pacingByCampaignName.entries()) {
        if (k.trim().toLowerCase() === campLower) return k.trim();
      }
    }
    const dspR = findDspLookupRowForCampaign(campLower, dspLookupRows);
    if (dspR) {
      const d = String(getField(dspR, 'Dashboard Campaign Names') ?? '').trim();
      const s = String(
        getField(dspR, 'DSP Insertion Order Names') ??
        getField(dspR, 'insertion_order_name') ??
        getField(dspR, 'DSP Name') ??
        getField(dspR, 'DSP Campaign Name') ??
        ''
      ).trim();
      return d || s || campLower;
    }
    return campLower;
  }

  /** @type {Record<string, unknown>[]} */
  const out = [];
  const sortedSeeds = [...seeds].sort();

  for (const campLower of sortedSeeds) {
    const pacingRow =
      pacingByCampaignName && pacingByCampaignName.size
        ? (() => {
            for (const [k, v] of pacingByCampaignName.entries()) {
              if (k.trim().toLowerCase() === campLower) return v;
            }
            return null;
          })()
        : null;

    const displayName = displayNameForSeed(campLower);
    const base = existingByName.get(campLower) || {};
    const row = { ...base };

    setMasterFieldIfEmpty(row, 'Dashboard Campaign Names', displayName);

    const dspR = findDspLookupRowForCampaign(campLower, dspLookupRows);
    if (dspR) {
      const dspName =
        getField(dspR, 'DSP Insertion Order Names') ??
        getField(dspR, 'insertion_order_name') ??
        getField(dspR, 'DSP Name') ??
        getField(dspR, 'DSP Campaign Name');
      const dspId =
        getField(dspR, 'DSP Insertion Order ID') ??
        getField(dspR, 'insertion_order_id') ??
        getField(dspR, 'DSP Campaign ID');
      setMasterFieldIfEmpty(row, 'DSP Insertion Order Names', dspName);
      setMasterFieldIfEmpty(row, 'DSP Insertion Order ID', dspId);
      setMasterFieldIfEmpty(row, 'Campaign Type', getField(dspR, 'Campaign Type'));
      setMasterFieldIfEmpty(row, 'Dashboard Campaign ID', getField(dspR, 'Dashboard Campaign ID'));
    }

    // Try exact name match first; fall back to first-numeric-ID match for multi-ID prefixes
    const perfDashId =
      perfMaps.byName.get(campLower) ??
      perfMaps.byFirstId.get(extractFirstCampaignNumericId(campLower) ?? '');
    setMasterFieldIfEmpty(row, 'Dashboard Campaign ID', perfDashId);

    if (pacingRow) {
      setMasterFieldIfEmpty(row, 'Campaign Start Date', pacingReportFlightStart(pacingRow));
      setMasterFieldIfEmpty(row, 'Campaign End Date', pacingReportFlightEnd(pacingRow));
    }

    out.push(canonicalizeMasterUploadRow(row));
  }

  for (const [name, row] of existingByName.entries()) {
    if (!seeds.has(name)) out.push(canonicalizeMasterUploadRow({ ...row }));
  }

  return dedupeMasterRowsByCampaignName(out);
}

module.exports = {
  normalizeMasterRow,
  normalizeMasterTable,
  resolveIDs,
  resolveByDashId,
  resolveByNxnId,
  resolvePerformanceFromMaster,
  pickCol,
  helperKeysFromMaster,
  nxnHelperFromInsertionOrderName,
  canonicalizeMasterUploadRow,
  syncMasterCampaignDatesFromPacingMap,
  mergePulledReportsIntoMaster,
  dedupeMasterRowsByCampaignName,
  extractFirstCampaignNumericId,
};
