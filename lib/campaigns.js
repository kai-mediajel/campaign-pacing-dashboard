/**
 * Computed campaigns, ROAS, summary (PLAN.md §5–6).
 */
const { store } = require('./store');
const { getField } = require('./reports');
const {
  normalizeMasterTable,
  resolveIDs,
  resolveByNxnId,
} = require('./masterJoin');
const { loadDspManagerLookup, resolveDspManager } = require('./dspManager');
const {
  pacingCampaignStatusFromPacingRow,
  pacingLabelFromRatio,
  remarksFromPacingLabel,
} = require('./pacingStatus');

// Loaded once at module init — auto-refreshed when server restarts
let _dspManagerMap = null;
function getDspManagerMap() {
  if (!_dspManagerMap) _dspManagerMap = loadDspManagerLookup();
  return _dspManagerMap;
}

const LIVE_STATUSES = new Set(['LIVE', 'APPROVED', 'LIVE_APPROVED']);
const EXCLUDED_STATUSES = new Set(['ARCHIVED']);

/** Campaign Type column + pacing math: name contains "Auction Plus" → Auction Plus; otherwise CPM */
function isAuctionPlusCampaignName(campaignName) {
  return String(campaignName || '').toLowerCase().includes('auction plus');
}

function campaignTypeLabelFromName(campaignName) {
  return isAuctionPlusCampaignName(campaignName) ? 'Auction Plus' : 'CPM';
}

/** Pacing CSV column names vary by export — use first matching field */
function pacingCampaignLabel(row) {
  return (
    getField(row, 'Campaign') ??
    getField(row, 'Campaign Name') ??
    getField(row, 'Campaign Title')
  );
}

/** First non-empty among common header spellings (Pacing export column names vary). */
function pacingCellFirst(row, names) {
  for (const n of names) {
    const v = getField(row, n);
    if (v != null && String(v).trim() !== '') return v;
  }
  return undefined;
}

function pacingStartDateLabel(row) {
  return pacingCellFirst(row, ['Start Date', 'startDate', 'Start date', 'Start Date (CLEAN)']);
}

function pacingEndDateLabel(row) {
  return pacingCellFirst(row, ['endDate', 'End Date', 'End date', 'End Date (CLEAN)']);
}

function parseDateCell(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v;
  const s = String(v).trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return new Date(+iso[1], +iso[2] - 1, +iso[3]);
  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (mdy) return new Date(+mdy[3], +mdy[1] - 1, +mdy[2]);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function dateInRange(d, start, end) {
  if (!d || !start || !end) return false;
  const t = d.getTime();
  return t >= start.getTime() && t <= end.getTime();
}

/**
 * Latest pacing row per Campaign name (max dateAdded).
 * @param {Record<string, unknown>[]} pacingData
 */
function latestPacingByCampaign(pacingData) {
  const map = new Map();
  for (const row of pacingData) {
    const name = String(pacingCampaignLabel(row) ?? '').trim();
    if (!name) continue;
    const prev = map.get(name);
    const da = String(row.dateAdded ?? '');
    if (!prev || da > String(prev.dateAdded ?? '')) map.set(name, row);
  }
  return map;
}

function computeRoasForDashboard(dashboardId, flightStart, flightEnd, performanceData) {
  if (!dashboardId || !flightStart || !flightEnd) return { roas: 0, totalSpend: 0, totalRevenue: 0 };
  let spend = 0;
  let revenue = 0;
  for (const r of performanceData) {
    const oid = getField(r, 'ORDER ID');
    if (String(oid ?? '').trim() !== String(dashboardId).trim()) continue;
    const d = parseDateCell(getField(r, 'DATE'));
    if (!d || !dateInRange(d, flightStart, flightEnd)) continue;
    spend += Number(r.SPEND_CLEAN ?? 0) || 0;
    revenue += Number(r.REVENUE ?? 0) || 0;
  }
  const roas = spend > 0 ? revenue / spend : 0;
  return { roas, totalSpend: spend, totalRevenue: revenue };
}

/**
 * AP Current Flight Spend Thru Yesterday:
 * SUMIFS('AP Campaigns YTD'!advertiser_invoice, insertion_order_id = nxnId, data_date >= flightStart, data_date <= yesterday)
 * @param {string|null} nxnId
 * @param {Date|null} flightStart
 * @param {Record<string,unknown>[]} nxnMtdAPRows
 */
function computeApCurrentFlightSpend(nxnId, flightStart, nxnMtdAPRows) {
  if (!nxnId || !flightStart || !nxnMtdAPRows.length) return 0;
  const id = String(nxnId).trim();
  const yesterday = new Date();
  yesterday.setHours(0, 0, 0, 0);
  yesterday.setDate(yesterday.getDate() - 1);
  let spend = 0;
  for (const r of nxnMtdAPRows) {
    if (String(getField(r, 'insertion_order_id') ?? '').trim() !== id) continue;
    const d = parseDateCell(getField(r, 'data_date'));
    if (!d || d < flightStart || d > yesterday) continue;
    spend += parseFloat(String(getField(r, 'advertiser_invoice') ?? '0')) || 0;
  }
  return spend;
}

/**
 * NXN Yesterday row: prefer match on Helper (= DSP Insertion Order ID), else insertion_order_name.
 * @param {string[]} campaignNames
 * @param {Record<string, unknown>[]} nxnYesterday
 * @param {string|null|undefined} dspInsertionOrderId
 */
function findNxnYesterdayRow(campaignNames, nxnYesterday, dspInsertionOrderId) {
  const id = dspInsertionOrderId ? String(dspInsertionOrderId).trim() : '';
  if (id) {
    for (const row of nxnYesterday) {
      if (String(getField(row, 'Helper') ?? '').trim() === id) return row;
    }
  }
  const needles = campaignNames.map((n) => String(n || '').trim().toLowerCase()).filter(Boolean);
  for (const row of nxnYesterday) {
    const ion = String(getField(row, 'insertion_order_name') ?? '').trim().toLowerCase();
    if (needles.some((n) => n === ion)) return row;
  }
  return null;
}

function extractPacingTrend(p) {
  const keys = [
    'Pace (Yesterday)',
    'Pace (2 days ago)',
    'Pace (3 days ago)',
    'Pace (4 days ago)',
    'Pace (5 days ago)',
    'Pace (6 days ago)',
    'Pace (7 days ago)',
  ];
  return keys.map((k) => {
    const v = getField(p, k);
    const n = parseFloat(String(v ?? '0'));
    return Number.isNaN(n) ? 0 : n;
  });
}

function aggregateApYtdByInsertionOrder(apYtdRows) {
  const map = new Map();
  for (const r of apYtdRows) {
    const id = String(getField(r, 'insertion_order_id') ?? '').trim();
    if (!id) continue;
    const cur = map.get(id) || { actions: 0, impressions: 0, spend: 0 };
    cur.actions += parseFloat(String(getField(r, 'actions') ?? '0')) || 0;
    cur.impressions += parseInt(String(getField(r, 'impressions') ?? '0'), 10) || 0;
    cur.spend += parseFloat(String(getField(r, 'advertiser_invoice') ?? '0')) || 0;
    map.set(id, cur);
  }
  return map;
}

/** CPM Campaign Budgets spreadsheet columns I & J (0-based indices 8 & 9). */
const CPM_BUDGET_COL_CURRENT_FLIGHT_START = 8;
const CPM_BUDGET_COL_CURRENT_FLIGHT_END = 9;

/**
 * Cell from CPM Budgets row: header name first, then column I/J position.
 * @param {Record<string, unknown>} row
 * @param {string} headerLabel
 * @param {number} colIndex
 */
function getCpmBudgetCell(row, headerLabel, colIndex) {
  const fromHeader = getField(row, headerLabel);
  if (fromHeader != null && String(fromHeader).trim() !== '') return fromHeader;
  const posKey = `__col${colIndex}`;
  const pos = row[posKey];
  if (pos != null && String(pos).trim() !== '') return pos;
  return null;
}

/**
 * Current flight window from CPM Budgets columns I (start) and J (end).
 * @param {Record<string, unknown>} row
 */
function cpmBudgetCurrentFlightDates(row) {
  return {
    start: parseDateCell(
      getCpmBudgetCell(row, 'Current Flight Date Start Date', CPM_BUDGET_COL_CURRENT_FLIGHT_START),
    ),
    end: parseDateCell(
      getCpmBudgetCell(row, 'Current Flight Date End Date', CPM_BUDGET_COL_CURRENT_FLIGHT_END),
    ),
  };
}

function todayAtMidnight() {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return t;
}

/**
 * Among CPM Budget rows for one Helper (DSP ID), pick the row whose columns I/J
 * describe the current flight: in-flight today, else nearest upcoming, else most recently ended.
 * @param {Record<string, unknown>[]} matches
 */
function pickLatestCpmBudgetRow(matches) {
  if (!matches.length) return null;
  return matches.reduce((best, r) => {
    const bestEnd = cpmBudgetCurrentFlightDates(best).end;
    const rEnd = cpmBudgetCurrentFlightDates(r).end;
    if (!bestEnd) return r;
    if (!rEnd) return best;
    return rEnd > bestEnd ? r : best;
  });
}

/**
 * CPM Campaign Budgets row for DSP Insertion Order ID (column A Helper).
 * @param {string|null} dspInsertionOrderId DSP Insertion Order ID from MASTER
 * @param {Record<string,unknown>[]} cpmBudgets
 */
function findCpmBudgetRow(dspInsertionOrderId, cpmBudgets) {
  if (!dspInsertionOrderId || !cpmBudgets.length) return null;
  const id = String(dspInsertionOrderId).trim();
  const matches = cpmBudgets.filter((r) => String(getField(r, 'Helper') ?? '').trim() === id);
  if (!matches.length) return null;
  return pickLatestCpmBudgetRow(matches);
}

/**
 * Find the active AP Budget row for a given NXN insertion order ID.
 * Same selection logic as findCpmBudgetRow — prefer current/future flight end date.
 * @param {string|null} nxnId
 * @param {Record<string,unknown>[]} apBudgets
 */
function findApBudgetRow(nxnId, apBudgets) {
  if (!nxnId || !apBudgets.length) return null;
  const id = String(nxnId).trim();
  const matches = apBudgets.filter((r) => String(getField(r, 'Helper') ?? '').trim() === id);
  if (!matches.length) return null;
  const today = Date.now();
  const withEnd = matches.filter((r) => {
    const e = parseDateCell(getField(r, 'Current Flight Date End Date'));
    return e && e.getTime() >= today;
  });
  const pool = withEnd.length ? withEnd : matches;
  return pool.reduce((best, r) => {
    const be = parseDateCell(getField(best, 'Current Flight Date End Date'));
    const re = parseDateCell(getField(r, 'Current Flight Date End Date'));
    if (!be) return r;
    if (!re) return best;
    return re > be ? r : best;
  });
}

/**
 * Parse a spend value that may have "$" and "," (e.g. "$3,888.00" → 3888).
 * @param {unknown} v
 */
function parseSpend(v) {
  return parseFloat(String(v ?? '0').replace(/[$,]/g, '')) || 0;
}

/** Parse impression counts from CPM Budgets / pacing (commas, optional decimals). */
function parseImpressionCount(v) {
  if (v == null || String(v).trim() === '') return null;
  const n = parseInt(String(v).replace(/[$,]/g, ''), 10);
  return Number.isNaN(n) ? null : n;
}

/**
 * CPM Current Flight NXN Pacing:
 * ((NXN Daily Impression × Current Days Left) + Current Actual Imps) ÷ Current Flight Total Imp Budget
 * @returns {{ ratio: number|null, missing: string[], zero: string[] }}
 */
function evaluateCpmNxnImpPacing({ nxnDailyImpression, currentDaysLeft, currentActualImps, totalFlightImpBudget }) {
  const missing = [];
  const zero = [];

  if (nxnDailyImpression == null) missing.push('NXN Daily Impression');
  else if (nxnDailyImpression === 0) zero.push('NXN Daily Impression');

  if (currentDaysLeft == null) missing.push('Current Days Left');
  else if (currentDaysLeft === 0) zero.push('Current Days Left');

  if (currentActualImps == null) missing.push('Current Actual Imps');
  else if (currentActualImps === 0) zero.push('Current Actual Imps');

  if (totalFlightImpBudget == null) {
    missing.push('Current Flight Total Imp Budget');
  } else if (totalFlightImpBudget === 0) {
    zero.push('Current Flight Total Imp Budget');
  }

  if (missing.length || totalFlightImpBudget == null || totalFlightImpBudget <= 0) {
    return { ratio: null, missing, zero };
  }

  const ratio =
    ((nxnDailyImpression ?? 0) * (currentDaysLeft ?? 0) + (currentActualImps ?? 0)) / totalFlightImpBudget;
  return { ratio, missing, zero };
}

function findApDailyByInsertionOrderName(name, apDailyRows) {
  const n = String(name || '').trim().toLowerCase();
  for (const r of apDailyRows) {
    const ion = String(getField(r, 'insertion_order_name') ?? '').trim().toLowerCase();
    if (ion === n) return r;
  }
  return null;
}

/**
 * @param {Record<string, unknown>} p pacing row (latest)
 * @param {ReturnType<normalizeMasterTable>[number]|null} masterNorm
 */
function buildOneCampaign(p, masterNorm, masterTable, performanceData, nxnYesterday, apYtdAgg, apDailyRows, cpmBudgetRow, apBudgetRow, nxnMtdAPRows) {
  const campaignName = String(pacingCampaignLabel(p) ?? '').trim();
  const status = pacingCampaignStatusFromPacingRow(p);

  const r = resolveIDs(campaignName, masterTable);
  const resolved = {
    nxnId: r?.nxnId ?? masterNorm?.dspInsertionOrderId ?? null,
    dashId: r?.dashId ?? masterNorm?.dashboardCampaignId ?? null,
    type: r?.type ?? masterNorm?.campaignType ?? 'unknown',
  };

  const dashId = resolved.dashId;
  const nxnIdStr = resolved.nxnId ? String(resolved.nxnId) : null;

  let flightStart = null;
  let flightEnd = null;
  let expectedImpsOverride = null;

  const displayCampaignType = campaignTypeLabelFromName(campaignName);
  const isAuctionPlus = displayCampaignType === 'Auction Plus';

  // Priority 1a: AP Budgets file for AuctionPlus — flight dates + spend budget (BP)
  if (isAuctionPlus && apBudgetRow) {
    flightStart = parseDateCell(getField(apBudgetRow, 'Current Flight Date Start Date'));
    flightEnd   = parseDateCell(getField(apBudgetRow, 'Current Flight Date End Date'));
  } else if (!isAuctionPlus && cpmBudgetRow) {
    // CPM: columns I & J only (no MASTER / Pacing override for these fields)
    const cpmFlight = cpmBudgetCurrentFlightDates(cpmBudgetRow);
    flightStart = cpmFlight.start;
    flightEnd = cpmFlight.end;
    const rawGoal = getField(cpmBudgetRow, 'IO Planned Impressions (Current Flight from Budget Tracker)');
    const goalN = parseImpressionCount(rawGoal);
    if (goalN != null && goalN > 0) expectedImpsOverride = goalN;
  } else {
    // No CPM/AP budget row — fall back to MASTER then Pacing
    if (masterNorm) {
      flightStart = parseDateCell(masterNorm.campaignStartDate);
      flightEnd = parseDateCell(masterNorm.campaignEndDate);
    }
    if (!flightStart) {
      flightStart = parseDateCell(pacingStartDateLabel(p));
    }
    if (!flightEnd) {
      flightEnd = parseDateCell(pacingEndDateLabel(p));
    }
    if (flightEnd && !flightStart) {
      flightStart = new Date(flightEnd.getTime() - 86400000 * 30);
    }
  }

  const roasBlock = computeRoasForDashboard(dashId, flightStart, flightEnd, performanceData);

  const daysLeft = parseInt(String(getField(p, 'Days Left') ?? '0'), 10) || 0;
  const daysIntoFlight = parseInt(String(getField(p, 'Days Into Flight') ?? '0'), 10) || 0;

  // SUMIFS: sum Performance IMPRESSIONS where ORDER ID = dashId AND date within current flight
  const perfActualImps = (() => {
    if (!dashId || !flightStart || !flightEnd) return null;
    const did = String(dashId).trim();
    let sum = 0;
    let hit = false;
    for (const r of performanceData) {
      if (String(getField(r, 'ORDER ID') ?? '').trim() !== did) continue;
      const d = parseDateCell(getField(r, 'DATE'));
      if (!d || !dateInRange(d, flightStart, flightEnd)) continue;
      sum += parseInt(String(getField(r, 'IMPRESSIONS') ?? '0'), 10) || 0;
      hit = true;
    }
    return hit ? sum : null;
  })();
  const actualImps = perfActualImps != null
    ? perfActualImps
    : (parseInt(String(getField(p, 'Actual Imps') ?? '0'), 10) || 0);
  // Use CPM Budgets current-flight impression goal if available, else fall back to Pacing Report
  const expectedImps = expectedImpsOverride ?? (parseInt(String(getField(p, 'Expected Imps') ?? '0'), 10) || 0);
  const impsLeft = parseInt(String(getField(p, 'Imps Left') ?? '0'), 10) || 0;
  const impsYesterday = parseInt(String(getField(p, 'Imps Yesterday') ?? '0'), 10) || 0;
  const dailyAvgLeft = parseInt(String(getField(p, 'Daily Avg Left') ?? '0'), 10) || 0;

  const shortfall = actualImps - expectedImps;
  const optimizeDailyTarget =
    shortfall < 0 ? Math.round((impsLeft + Math.abs(shortfall)) / 3) : Math.round(impsLeft / Math.max(daysLeft, 1));

  const totalBudget = actualImps + impsLeft || expectedImps || 0;
  const otiBudgetPct = totalBudget > 0 ? actualImps / totalBudget : 0;

  const namesForNxn = [campaignName, masterNorm?.dspName, masterNorm?.dashboardName].filter(Boolean);
  const nxnRow = findNxnYesterdayRow(namesForNxn, nxnYesterday, nxnIdStr);
  const nxnImpsYesterdayRaw = nxnRow ? parseImpressionCount(getField(nxnRow, 'impressions')) : null;
  const nxnImpsYesterday = nxnImpsYesterdayRaw ?? 0;
  const nxnSpendYesterday = nxnRow
    ? parseFloat(String(getField(nxnRow, 'advertiser_invoice') ?? '0')) || 0
    : 0;

  let discrepancyPct = 0;
  if (impsYesterday > 0) {
    discrepancyPct = ((nxnImpsYesterday - impsYesterday) / impsYesterday) * 100;
  }

  const ctrRaw = getField(p, 'CTR');
  const ctr = parseFloat(String(ctrRaw ?? '0')) || 0;

  // Resolve assignee from static DSP Manager file, falling back to pacing row field
  const dspMap = getDspManagerMap();
  const assigneeFromFile = resolveDspManager(campaignName, dspMap)
    || (masterNorm ? resolveDspManager(masterNorm.dspName, dspMap) : null)
    || (masterNorm ? resolveDspManager(masterNorm.dashboardName, dspMap) : null);
  const assigneeRaw = getField(p, 'Assignee');
  const assigneeStr = assigneeFromFile
    || (assigneeRaw != null && String(assigneeRaw).trim() !== '' ? String(assigneeRaw).trim() : null)
    || 'Unassigned';

  const apAgg = nxnIdStr ? apYtdAgg.get(nxnIdStr) : null;
  const apDaily = findApDailyByInsertionOrderName(masterNorm?.dspName || campaignName, apDailyRows);

  // ── Date-computed fields (from actual flight dates, not Pacing Report integers) ──
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const currentDaysInFlight = flightStart
    ? Math.max(0, Math.floor((today - flightStart) / 86400000) + 1)
    : daysIntoFlight;
  const currentDaysLeft = flightEnd
    ? Math.max(0, Math.floor((flightEnd - today) / 86400000))
    : daysLeft;
  const currentTotalFlightDates = currentDaysLeft + currentDaysInFlight;

  // ── Budget columns (col 11, 12, 13 — 1-based) ──
  // CPM: impression-based values from CPM Budgets file
  // AP:  spend-based values from AP Budgets file
  const paidImps = isAuctionPlus
    ? (apBudgetRow ? parseSpend(getField(apBudgetRow, 'IO Planned Spend (Current Flight from Budget Tracker)')) : 0)
    : (cpmBudgetRow
      ? parseImpressionCount(getField(cpmBudgetRow, 'IO Planned Impressions (Current Flight from Budget Tracker)')) ?? 0
      : 0);
  const avImps = isAuctionPlus
    ? (apBudgetRow ? parseSpend(getField(apBudgetRow, 'AV + Incident Spend (Current Flight From Budget Tracker)')) : 0)
    : (cpmBudgetRow
      ? parseImpressionCount(getField(cpmBudgetRow, 'AV + Incident Imps (Current Flight From Budget Tracker)')) ?? 0
      : 0);

  let totalFlightBudget = null;
  if (isAuctionPlus) {
    totalFlightBudget = apBudgetRow
      ? parseSpend(getField(apBudgetRow, 'Total Current Flight Spend Budget'))
      : null;
  } else if (cpmBudgetRow) {
    totalFlightBudget = parseImpressionCount(getField(cpmBudgetRow, 'Total Current Flight Budget'));
  }

  // ── Current Flight NXN Pacing ──
  let nxnImpPacing = null;
  let nxnPacingMissing = [];
  let nxnPacingZero = [];
  if (isAuctionPlus) {
    const missing = [];
    const zero = [];
    const apCurrentSpend = computeApCurrentFlightSpend(nxnIdStr, flightStart, nxnMtdAPRows || []);
    if (nxnSpendYesterday === 0 && !nxnRow) missing.push('NXN Daily Spend');
    else if (nxnSpendYesterday === 0) zero.push('NXN Daily Spend');
    if (currentDaysLeft === 0 && !flightEnd) missing.push('Current Days Left');
    else if (currentDaysLeft === 0) zero.push('Current Days Left');
    if (apCurrentSpend === 0) zero.push('Current Flight Dashboard Overall Spend Thru Yesterday');
    if (totalFlightBudget == null) {
      missing.push('Current Flight Total Spend Budget');
    } else if (totalFlightBudget === 0) {
      zero.push('Current Flight Total Spend Budget');
    }
    nxnPacingMissing = missing;
    nxnPacingZero = zero;
    if (!missing.length && totalFlightBudget != null && totalFlightBudget > 0) {
      nxnImpPacing =
        ((nxnSpendYesterday * currentDaysLeft) + apCurrentSpend) / totalFlightBudget;
    }
  } else {
    const hasDaysLeftSource =
      !!flightEnd ||
      (getField(p, 'Days Left') != null && String(getField(p, 'Days Left')).trim() !== '');
    const cpmEval = evaluateCpmNxnImpPacing({
      nxnDailyImpression: nxnRow ? nxnImpsYesterdayRaw : null,
      currentDaysLeft: hasDaysLeftSource ? currentDaysLeft : null,
      currentActualImps: actualImps,
      totalFlightImpBudget: cpmBudgetRow ? totalFlightBudget : null,
    });
    if (!cpmBudgetRow && nxnIdStr) {
      cpmEval.missing.push('CPM Budgets row (no match for DSP Insertion Order ID)');
    } else if (!cpmBudgetRow) {
      cpmEval.missing.push('CPM Budgets row (DSP Insertion Order ID not set)');
    }
    if (!nxnRow && nxnIdStr && !cpmEval.missing.includes('NXN Daily Impression')) {
      cpmEval.missing.push('NXN Daily Impression (no NXN Yesterday row for DSP ID)');
    }
    nxnImpPacing = cpmEval.ratio;
    nxnPacingMissing = cpmEval.missing;
    nxnPacingZero = cpmEval.zero;
  }

  // Pacing Report Pace (All-time) — fallback only when NXN formula cannot run.
  const pacingRatioFromReport = parseFloat(String(getField(p, 'Pace (All-time)') ?? '0')) || 0;

  // Status uses Current Flight NXN Pacing when computable (CPM + AP); else Pace (All-time).
  const statusRatio = nxnImpPacing != null ? nxnImpPacing : pacingRatioFromReport;
  const pacingLabel = pacingLabelFromRatio(statusRatio);
  const nxnPacingLabel = nxnImpPacing != null ? pacingLabelFromRatio(nxnImpPacing) : null;
  const remarks = remarksFromPacingLabel(pacingLabel);
  const nxnPacingRemarks = nxnPacingLabel ? remarksFromPacingLabel(nxnPacingLabel) : null;

  const totalFlightBudgetDisplay = totalFlightBudget ?? 0;

  return {
    nxnId: nxnIdStr,
    dashboardId: dashId,
    campaign: campaignName,
    status,
    campaignType: displayCampaignType,
    assignee: assigneeStr,
    accountManager: null,
    // Flight dates
    flightStart: flightStart ? flightStart.toISOString().slice(0, 10) : null,
    flightEnd: flightEnd ? flightEnd.toISOString().slice(0, 10) : null,
    currentTotalFlightDates,
    currentDaysInFlight,
    currentDaysLeft,
    // Budget columns (spend for AP, impressions for CPM)
    paidImps,
    avImps,
    totalImpBudget: totalFlightBudgetDisplay,
    totalActualImps: perfActualImps != null ? perfActualImps : actualImps,
    cpmBudgetRowFound: !isAuctionPlus && !!cpmBudgetRow,
    nxnYesterdayRowFound: !!nxnRow,
    // NXN pacing (impression-based for CPM, spend-based for AP)
    nxnImpPacing: nxnImpPacing != null ? Math.round(nxnImpPacing * 10000) / 10000 : null,
    nxnPacingLabel,
    nxnPacingRemarks,
    nxnPacingMissing,
    nxnPacingZero,
    inputIssues: {
      nxnImpsYesterday:
        !nxnRow && nxnIdStr
          ? 'Missing (no NXN Yesterday row for DSP Insertion Order ID)'
          : nxnImpsYesterdayRaw === 0
            ? 'Zero'
            : null,
      currentDaysLeft:
        !flightEnd && !(getField(p, 'Days Left') != null && String(getField(p, 'Days Left')).trim() !== '')
          ? 'Missing (no flight end / Days Left)'
          : currentDaysLeft === 0
            ? 'Zero'
            : null,
      actualImps: actualImps === 0 ? 'Zero' : null,
      totalImpBudget: !isAuctionPlus
        ? !cpmBudgetRow
          ? 'Missing (no CPM Budgets row for DSP Insertion Order ID)'
          : totalFlightBudget == null || totalFlightBudget === 0
            ? 'Missing or zero'
            : null
        : null,
      nxnImpPacing:
        [...nxnPacingMissing, ...nxnPacingZero].length > 0
          ? [...nxnPacingMissing, ...nxnPacingZero].join('; ')
          : null,
    },
    // Legacy / other fields
    daysInFlight: currentDaysInFlight,
    daysLeft: currentDaysLeft,
    daysElapsed: currentDaysInFlight,
    impressionBudget: totalFlightBudget || totalBudget,
    actualImps,
    expectedImps,
    impsLeft,
    impsYesterday,
    dailyAvgLeft,
    pacingPct: statusRatio,
    pacingRatioFromReport,
    pacingLabel,
    remarks,
    shortfall,
    optimizeDailyTarget,
    roas: Math.round(roasBlock.roas * 100) / 100,
    ctr,
    nxnImpsYesterday,
    nxnSpendYesterday,
    discrepancyPct: Math.round(discrepancyPct * 100) / 100,
    pacingTrend: extractPacingTrend(p),
    totalSpend: Math.round(roasBlock.totalSpend * 100) / 100,
    totalRevenue: Math.round(roasBlock.totalRevenue * 100) / 100,
    otiBudgetPct: Math.round(otiBudgetPct * 1000) / 1000,
    apActions: apAgg ? Math.round(apAgg.actions) : null,
    apImpressionsYtd: apAgg ? apAgg.impressions : null,
    apEcpm: apDaily ? getField(apDaily, 'advertiser_ecpm') : null,
    apEcpc: apDaily ? getField(apDaily, 'advertiser_ecpc') : null,
  };
}

function buildCampaignsList(options = {}) {
  const { statusFilter = 'live', campaignTypeFilter } = options;
  const masterTable = normalizeMasterTable(store.master);
  const pacingMap = latestPacingByCampaign(store.pacingData);
  const apYtdAgg = aggregateApYtdByInsertionOrder(store.nxnMtdAP);

  const out = [];
  for (const p of pacingMap.values()) {
    const status = String(pacingCampaignStatusFromPacingRow(p))
      .trim()
      .toUpperCase()
      .replace(/\s+/g, '_');
    if (EXCLUDED_STATUSES.has(status)) continue;
    if (statusFilter === 'live' && !LIVE_STATUSES.has(status)) continue;

    const campaignName = String(pacingCampaignLabel(p) ?? '').trim();
    const rid = resolveIDs(campaignName, masterTable);
    const masterNorm =
      (rid?.nxnId ? resolveByNxnId(rid.nxnId, masterTable) : null) ||
      masterTable.find((m) => m.dashboardName === campaignName || m.dspName === campaignName) ||
      null;

    if (!masterNorm) continue;

    const dashId = rid?.dashId ?? masterNorm?.dashboardCampaignId;
    const nxnId = rid?.nxnId ?? masterNorm?.dspInsertionOrderId ?? null;
    const cpmBudgetRow = findCpmBudgetRow(nxnId, store.cpmBudgets);
    const apBudgetRow  = findApBudgetRow(nxnId, store.apBudgets);

    const row = buildOneCampaign(
      p,
      masterNorm,
      masterTable,
      store.performanceData,
      store.nxnYesterday,
      apYtdAgg,
      store.apNaming,
      cpmBudgetRow,
      apBudgetRow,
      store.nxnMtdAP,
    );

    if (campaignTypeFilter) {
      const want = String(campaignTypeFilter).toLowerCase();
      const nameIsAp = isAuctionPlusCampaignName(row.campaign);
      if (want === 'auctionplus' || want === 'auction') {
        if (!nameIsAp) continue;
      } else if (want === 'cpm') {
        if (nameIsAp) continue;
      } else {
        const ct = String(row.campaignType || '').toLowerCase();
        if (!ct.includes(want)) continue;
      }
    }

    out.push(row);
  }

  return out;
}

function getCampaignByNxnId(nxnId) {
  const masterTable = normalizeMasterTable(store.master);
  const m = resolveByNxnId(nxnId, masterTable);
  if (!m) return null;
  const pacingMap = latestPacingByCampaign(store.pacingData);
  let p = null;
  for (const row of pacingMap.values()) {
    const name = String(pacingCampaignLabel(row) ?? '').trim();
    const r = resolveIDs(name, masterTable);
    if (r && String(r.nxnId) === String(nxnId)) {
      p = row;
      break;
    }
    if (name === m.dashboardName || name === m.dspName) {
      p = row;
      break;
    }
  }
  if (!p) return null;
  const cpmBudgetRow = findCpmBudgetRow(m.dspInsertionOrderId, store.cpmBudgets);
  const apBudgetRow  = findApBudgetRow(m.dspInsertionOrderId, store.apBudgets);
  const apYtdAgg = aggregateApYtdByInsertionOrder(store.nxnMtdAP);
  return buildOneCampaign(
    p,
    m,
    masterTable,
    store.performanceData,
    store.nxnYesterday,
    apYtdAgg,
    store.apNaming,
    cpmBudgetRow,
    apBudgetRow,
    store.nxnMtdAP,
  );
}

function getSummary() {
  const all = buildCampaignsList({ statusFilter: 'live' });
  const countLabel = (label) => all.filter((c) => c.pacingLabel === label).length;

  const onPace = countLabel('Green');
  const behind = countLabel('Yellow');
  const critical = countLabel('Red');

  const byType = (pred) => {
    const sub = all.filter(pred);
    const n = sub.length;
    const on = sub.filter((c) => c.pacingLabel === 'Green').length;
    return {
      total: n,
      onPace: on,
      behind: sub.filter((c) => c.pacingLabel === 'Yellow').length,
      critical: sub.filter((c) => c.pacingLabel === 'Red').length,
      onPacePct: n > 0 ? Math.round((on / n) * 1000) / 10 : 0,
    };
  };

  const cpm = byType((c) => String(c.campaignType || '').toLowerCase().includes('cpm'));
  const ap = byType((c) => String(c.campaignType || '').toLowerCase().includes('auction'));

  const assigneeMap = new Map();
  for (const c of all) {
    const a = c.assignee || 'Unassigned';
    if (!assigneeMap.has(a)) assigneeMap.set(a, { assignee: a, campaigns: 0, onPace: 0, critical: 0 });
    const g = assigneeMap.get(a);
    g.campaigns += 1;
    if (c.pacingLabel === 'Green') g.onPace += 1;
    if (c.pacingLabel === 'Red') g.critical += 1;
  }

  const byAssignee = [...assigneeMap.values()].map((g) => ({
    assignee: g.assignee,
    campaigns: g.campaigns,
    onPacePct: g.campaigns > 0 ? Math.round((g.onPace / g.campaigns) * 1000) / 10 : 0,
    criticalCount: g.critical,
  }));

  const n = all.length || 1;
  const pacingDistribution = {
    green: onPace,
    yellow: behind,
    red: critical,
    greenPct: Math.round((onPace / n) * 1000) / 10,
    yellowPct: Math.round((behind / n) * 1000) / 10,
    redPct: Math.round((critical / n) * 1000) / 10,
  };

  const todayStr = new Date().toISOString().slice(0, 10);
  const endingToday = all.filter((c) => c.flightEnd === todayStr).length;
  const endingInNext7Days = all.filter(
    (c) => c.currentDaysLeft != null && c.currentDaysLeft >= 1 && c.currentDaysLeft <= 7,
  ).length;

  return {
    totals: {
      all: {
        total: all.length,
        onPace,
        behind,
        critical,
      },
      cpm,
      auctionPlus: ap,
    },
    byAssignee,
    pacingDistribution,
    endingToday,
    endingInNext7Days,
  };
}

module.exports = {
  buildCampaignsList,
  getCampaignByNxnId,
  getSummary,
  latestPacingByCampaign,
};