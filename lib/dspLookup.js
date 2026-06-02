/**
 * store.dspLookup: Nexxen DSP Campaign ID and Name Lookup file (or merge of that file + MASTER + AP YTD).
 * Rows use headers such as DSP Campaign ID, DSP Name / DSP Campaign Name.
 */
const { normalizeMasterTable } = require('./masterJoin');
const { getField } = require('./reports');
const { store } = require('./store');

/**
 * Merge MASTER + NXN MTD AP into store.dspLookup.
 * Rows from a dedicated DSP_LOOKUP upload are kept as the base (by insertion order id);
 * MASTER/AP enrich columns and add ids not present in the file.
 */
function syncDspLookupFromStore() {
  const byId = new Map();

  for (const row of [...(store.rawDspLookup || store.dspLookup || [])]) {
    const id = String(
      getField(row, 'DSP Insertion Order ID') ??
      getField(row, 'insertion_order_id') ??
      getField(row, 'DSP Campaign ID') ??
      ''
    ).trim();
    if (!id) continue;
    byId.set(id, { ...row });
  }

  const norm = normalizeMasterTable(store.master);
  for (const m of norm) {
    const id = String(m.dspInsertionOrderId || '').trim();
    if (!id) continue;
    const cur = byId.get(id) || {};
    const resolvedDspName =
      (String(
        getField(cur, 'DSP Insertion Order Names') ??
        getField(cur, 'insertion_order_name') ??
        getField(cur, 'DSP Name') ??
        ''
      ).trim() || m.dspName) || null;
    byId.set(id, {
      ...cur,
      'DSP Campaign ID': id,
      'DSP Insertion Order ID': id,
      'DSP Name': resolvedDspName,
      'DSP Insertion Order Names': resolvedDspName,
      'Dashboard Campaign Names': m.dashboardName || cur['Dashboard Campaign Names'],
      'Dashboard Campaign ID': m.dashboardCampaignId || cur['Dashboard Campaign ID'],
      'Campaign Type': m.campaignType || cur['Campaign Type'],
    });
  }

  for (const r of store.nxnMtdAP) {
    const id = String(getField(r, 'insertion_order_id') ?? '').trim();
    const name = String(getField(r, 'insertion_order_name') ?? '').trim();
    if (!id || byId.has(id)) continue;
    byId.set(id, {
      'DSP Campaign ID': id,
      'DSP Insertion Order ID': id,
      'DSP Name': name,
      'DSP Insertion Order Names': name,
    });
  }

  store.dspLookup = [...byId.values()];
  if (store.dspLookup.length) {
    store.biweeklyUploadedAt.dspLookup = new Date().toISOString();
  }
}

module.exports = { syncDspLookupFromStore };
