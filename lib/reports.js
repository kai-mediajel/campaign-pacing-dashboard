/**
 * Report type detection and field cleaning (PLAN.md §6c, §6e).
 */
const path = require('path');

/** @typedef {'AP_DAILY'|'AP_YTD'|'NXN_YESTERDAY'|'PERFORMANCE'|'PACING'|'MASTER'|'CPM_BUDGETS'|'AP_BUDGETS'|'DSP_LOOKUP'|'LEGACY_JSON'} ReportType */

function normalizeHeaderKey(s) {
  return String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * @param {string[]} headers lowercased trimmed header cells
 */
function hasPacingCampaignColumn(h) {
  return h.some((x) => x === 'campaign' || x === 'campaign name' || x === 'campaign title');
}

/** Pace (All-time) with flexible spacing / parentheses */
function hasPacingAllTimePaceColumn(h) {
  return h.some((x) => {
    if (!x.includes('pace')) return false;
    const compact = x.replace(/\s/g, '');
    return compact.includes('all-time') || compact.includes('alltime');
  });
}

/** endDate, End Date, end date (CLEAN), etc. */
function hasPacingEndDateColumn(h) {
  return h.some((x) => {
    const compact = x.replace(/\s/g, '');
    if (compact === 'enddate' || compact === 'enddate(clean)') return true;
    if (x === 'end date' || x === 'end date (clean)') return true;
    return false;
  });
}

/**
 * @param {string[]} headers
 * @param {string} [filename] original upload name (Nexxen uses report title as filename)
 * @returns {ReportType|null}
 */
function detectReportType(headers, filename = '') {
  const h = headers.map((x) => normalizeHeaderKey(x));

  // AP Campaigns YTD — full MTD dump (check before AP Daily: daily exports often also have data_date + metrics)
  if (h.includes('data_date') && h.includes('insertion_order_id') && h.includes('two_sec_viewable_imps')) {
    return 'AP_YTD';
  }
  // Auction Plus Report Daily — line-level; may include data_date (older logic wrongly required !data_date)
  if (h.includes('insertion_order_name') && h.includes('advertiser_ecpm')) {
    return 'AP_DAILY';
  }
  // Yesterday Spend: 7 cols with Helper (NXN ID from MASTER) or legacy 6-col export without Helper
  if (h.includes('data_date') && h.includes('insertion_order_name')) {
    if (h.includes('helper') && h.length === 7) return 'NXN_YESTERDAY';
    if (h.length === 6) return 'NXN_YESTERDAY';
  }
  if (h.includes('date') && h.includes('order id') && h.includes('revenue')) {
    return 'PERFORMANCE';
  }
  // Main pacing grid: campaign + all-time pace + flight end (header names vary by export)
  if (hasPacingCampaignColumn(h) && hasPacingAllTimePaceColumn(h) && hasPacingEndDateColumn(h)) {
    return 'PACING';
  }
  if (
    h.includes('dashboard campaign names') &&
    h.includes('dsp insertion order id') &&
    (h.includes('dashboard campaign id') || h.includes('campaign order id'))
  ) {
    return 'MASTER';
  }
  // AuctionPlus Campaign Budgets — spend-based pacing (has "spend budget" not "impressions")
  if (h.includes('helper') && h.includes('total current flight spend budget')) {
    return 'AP_BUDGETS';
  }
  // CPM Campaign Budgets — flight dates + expected impressions per insertion order
  if (h.includes('helper') && h.includes('campaign') && h.includes('total budget') && h.includes('current flight date start date')) {
    return 'CPM_BUDGETS';
  }
  // DSP lookup: "DSP Campaign ID", "DSP Name", "DSP Campaign Name" are all valid header variants
  if (
    h.includes('dsp campaign id') ||
    h.includes('dsp name') ||
    h.includes('dsp campaign name') ||
    (h.some((x) => x.startsWith('dsp') && x.includes('id')) &&
      h.some((x) => x.startsWith('dsp') && x.includes('name')))
  ) {
    return 'DSP_LOOKUP';
  }

  const base = path.basename(String(filename || '').trim()).toLowerCase();
  if (
    base &&
    /dsp/.test(base) &&
    /lookup|name/.test(base) &&
    h.filter((x) => x && x.trim() !== '').length >= 2
  ) {
    return 'DSP_LOOKUP';
  }
  // AuctionPlus Campaign Budgets — filename hint (must come before CPM hint to avoid misclassification)
  if (
    base &&
    (/auction.?plus.*budget|auctionplus.*budget/i.test(base) || (/auction.?plus/i.test(base) && /budget/i.test(base))) &&
    h.includes('helper')
  ) {
    return 'AP_BUDGETS';
  }
  // CPM Campaign Budgets — filename hint (Drive / manual uploads often use "CPM Budgets" in the name)
  if (
    base &&
    (/cpm[-_ ]?budget|cpm campaign budget/i.test(base) || (/campaign budget/i.test(base) && /cpm/i.test(base))) &&
    h.includes('helper') &&
    (h.includes('campaign') || h.includes('total budget'))
  ) {
    return 'CPM_BUDGETS';
  }
  return null;
}

function getField(obj, name) {
  const needle = name.toLowerCase();
  for (const k of Object.keys(obj)) {
    if (k.toLowerCase() === needle) return obj[k];
  }
  return undefined;
}

/**
 * Turn Google Sheet error tokens into null (PLAN.md Notes for Cursor).
 * @param {Record<string, unknown>} obj
 * @returns {Record<string, unknown>}
 */
function sanitizeSheetErrors(obj) {
  const out = { ...obj };
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (v == null || v === '') {
      out[k] = null;
      continue;
    }
    if (typeof v === 'number' || typeof v === 'boolean') continue;
    const s = String(v).trim();
    if (/^#N\/A$/i.test(s) || /^#VALUE!$/i.test(s) || /^#DIV\/0!$/i.test(s)) {
      out[k] = null;
    }
  }
  return out;
}

/**
 * @param {Record<string, unknown>} row
 * @param {ReportType|null} type
 * @returns {Record<string, unknown>}
 */
function cleanRow(row, type) {
  const out = { ...row };

  if (type === 'PERFORMANCE') {
    const spend = getField(out, 'SPEND');
    out.SPEND_CLEAN = parseFloat(String(spend ?? '0').replace(/[$,]/g, '')) || 0;
    const ctr = getField(out, 'CTR');
    out.CTR_CLEAN = parseFloat(String(ctr ?? '0').replace(/%/g, '')) || 0;
    const rev = getField(out, 'REVENUE');
    out.REVENUE = parseFloat(String(rev ?? '0')) || 0;
    const imps = getField(out, 'IMPRESSIONS');
    out.IMPRESSIONS = parseInt(String(imps ?? '0'), 10) || 0;
  }

  if (type === 'PACING') {
    const numComma = (v) => parseInt(String(v ?? '0').replace(/,/g, ''), 10) || 0;
    // Pace values in CSV are in percentage form (e.g. 162.27 = 162.27%) — divide by 100 for ratio
    const paceRatio = (v) => (parseFloat(String(v ?? '0')) || 0) / 100;
    out['Expected Imps'] = numComma(getField(out, 'Expected Imps'));
    out['Actual Imps'] = numComma(getField(out, 'Actual Imps'));
    out['Imps Left'] = numComma(getField(out, 'Imps Left'));
    out['Imps Yesterday'] = numComma(getField(out, 'Imps Yesterday'));
    out['Daily Avg Left'] = numComma(getField(out, 'Daily Avg Left'));
    out['Pace (All-time)'] = paceRatio(getField(out, 'Pace (All-time)'));
    out['Pace (Yesterday)'] = paceRatio(getField(out, 'Pace (Yesterday)'));
    out['Pace (2 days ago)'] = paceRatio(getField(out, 'Pace (2 days ago)'));
    out['Pace (3 days ago)'] = paceRatio(getField(out, 'Pace (3 days ago)'));
    out['Pace (4 days ago)'] = paceRatio(getField(out, 'Pace (4 days ago)'));
    out['Pace (5 days ago)'] = paceRatio(getField(out, 'Pace (5 days ago)'));
    out['Pace (6 days ago)'] = paceRatio(getField(out, 'Pace (6 days ago)'));
    out['Pace (7 days ago)'] = paceRatio(getField(out, 'Pace (7 days ago)'));
  }

  return out;
}

module.exports = { detectReportType, cleanRow, getField, sanitizeSheetErrors, normalizeHeaderKey };
