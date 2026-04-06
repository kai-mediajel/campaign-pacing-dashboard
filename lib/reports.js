/**
 * Report type detection and field cleaning (PLAN.md §6c, §6e).
 */

/** @typedef {'AP_DAILY'|'AP_YTD'|'NXN_YESTERDAY'|'PERFORMANCE'|'PACING'|'MASTER'|'CAMPAIGN_DATES'|'DSP_LOOKUP'} ReportType */

/**
 * @param {string[]} headers
 * @returns {ReportType|null}
 */
function detectReportType(headers) {
  const h = headers.map((x) => (x != null ? String(x).trim().toLowerCase() : ''));

  if (h.includes('insertion_order_name') && h.includes('advertiser_ecpm') && !h.includes('data_date')) {
    return 'AP_DAILY';
  }
  if (h.includes('data_date') && h.includes('insertion_order_id') && h.includes('two_sec_viewable_imps')) {
    return 'AP_YTD';
  }
  if (h.includes('data_date') && h.includes('insertion_order_name') && h.length === 6) {
    return 'NXN_YESTERDAY';
  }
  if (h.includes('date') && h.includes('order id') && h.includes('revenue')) {
    return 'PERFORMANCE';
  }
  if (h.includes('campaign') && h.includes('pace (all-time)') && h.includes('enddate')) {
    return 'PACING';
  }
  if (h.includes('dashboard campaign names') && h.includes('dsp insertion order id')) {
    return 'MASTER';
  }
  if (h.includes('campaign title') && h.includes('start date (clean)')) {
    return 'CAMPAIGN_DATES';
  }
  if (h.includes('dsp campaign id') || h.includes('dsp name')) {
    return 'DSP_LOOKUP';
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
    out['Expected Imps'] = numComma(getField(out, 'Expected Imps'));
    out['Actual Imps'] = numComma(getField(out, 'Actual Imps'));
    out['Imps Left'] = numComma(getField(out, 'Imps Left'));
    out['Daily Avg Left'] = numComma(getField(out, 'Daily Avg Left'));
    const pace = getField(out, 'Pace (All-time)');
    out['Pace (All-time)'] = parseFloat(String(pace ?? '0')) || 0;
  }

  return out;
}

module.exports = { detectReportType, cleanRow, getField, sanitizeSheetErrors };
