/**
 * MASTER CAMPAIGN ID JOIN LOOKUP — normalization and resolution (PLAN.md §4).
 */
const { getField } = require('./reports');

/**
 * Pick first column value (unnamed Dashboard ID in Campaign Start End uploads).
 * @param {Record<string, unknown>} row
 */
function getFirstColumnValue(row) {
  const keys = Object.keys(row);
  if (!keys.length) return null;
  return row[keys[0]];
}

/**
 * Find value by flexible header match on row keys.
 * @param {Record<string, unknown>} row
 * @param {string[]} patterns
 */
function pickCol(row, patterns) {
  const keys = Object.keys(row);
  for (const p of patterns) {
    const pl = p.toLowerCase();
    const exact = keys.find((k) => k.toLowerCase().trim() === pl);
    if (exact != null) return row[exact];
  }
  for (const p of patterns) {
    const pl = p.toLowerCase();
    const inc = keys.find((k) => k.toLowerCase().includes(pl));
    if (inc != null) return row[inc];
  }
  return null;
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
 * @param {Record<string, unknown>[]} campaignDateRows
 * @param {string} dashboardCampaignId
 */
function findCampaignDatesRow(dashboardCampaignId, campaignDateRows) {
  const id = String(dashboardCampaignId || '').trim();
  if (!id) return null;
  for (const row of campaignDateRows) {
    const first = getFirstColumnValue(row);
    const alt = getField(row, 'ORDER ID') ?? pickCol(row, ['Dashboard Campaign ID']);
    const cand = first != null && String(first).trim() !== '' ? String(first).trim() : String(alt ?? '').trim();
    if (cand === id) return row;
  }
  return null;
}

module.exports = {
  normalizeMasterRow,
  normalizeMasterTable,
  resolveIDs,
  resolveByDashId,
  resolveByNxnId,
  getFirstColumnValue,
  pickCol,
  findCampaignDatesRow,
};
