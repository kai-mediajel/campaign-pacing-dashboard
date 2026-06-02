/**
 * Advertiser Performance Report — sheet-parity columns (Dashboard Reports Data).
 * Notes, Campaign Type, Month, Helper (NXN ID), SPEND (CLEAN USE THIS).
 */
const { getField, sanitizeSheetErrors } = require('./reports');
const { normalizeMasterTable, resolvePerformanceFromMaster } = require('./masterJoin');

function parseDateFlexible(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v;
  const s = String(v).trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return new Date(+iso[1], +iso[2] - 1, +iso[3]);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function dateKey(v) {
  const d = parseDateFlexible(v);
  if (!d) return '';
  return d.toISOString().slice(0, 10);
}

/** EOMONTH(A2,-1)+1 — first day of month for DATE. */
function monthStartIso(dateVal) {
  const d = parseDateFlexible(dateVal);
  if (!d) return null;
  const y = d.getFullYear();
  const m = d.getMonth();
  return `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

function isAuctionPlusCampaignType(ct) {
  return String(ct || '').toLowerCase().includes('auction');
}

/**
 * SUMIFS on NXN Data MTD AP: sum advertiser_invoice where data_date = date and insertion_order_id = nxnId.
 * @param {Record<string, unknown>[]} nxnMtdRows
 * @param {unknown} dateVal performance DATE
 * @param {string|null|undefined} insertionOrderId Helper (NXN ID)
 */
function sumApMtdSpendForDateAndInsertionOrder(nxnMtdRows, dateVal, insertionOrderId) {
  const dk = dateKey(dateVal);
  const id = String(insertionOrderId ?? '').trim();
  if (!dk || !id) return 0;
  let sum = 0;
  for (const r of nxnMtdRows) {
    if (dateKey(getField(r, 'data_date')) !== dk) continue;
    if (String(getField(r, 'insertion_order_id') ?? '').trim() !== id) continue;
    sum += parseFloat(String(getField(r, 'advertiser_invoice') ?? '0')) || 0;
  }
  return sum;
}

/**
 * @param {Record<string, unknown>[]} rows cleaned performance rows
 * @param {Record<string, unknown>[]} masterRows
 * @param {Record<string, unknown>[]} nxnMtdRows AP YTD / NXN Data MTD AP
 */
function enrichPerformanceRows(rows, masterRows, nxnMtdRows) {
  const masterTable = normalizeMasterTable(masterRows || []);
  const mtd = nxnMtdRows || [];

  return rows.map((row) => {
    const out = { ...row };
    const orderId = getField(out, 'ORDER ID');
    const fromMaster = resolvePerformanceFromMaster(orderId, masterTable);

    out.Notes = fromMaster.notes != null ? fromMaster.notes : getField(out, 'Notes');
    out['Campaign Type'] = fromMaster.campaignType != null ? fromMaster.campaignType : getField(out, 'Campaign Type');
    out['Helper (NXN ID)'] =
      fromMaster.nxnId != null ? String(fromMaster.nxnId) : getField(out, 'Helper (NXN ID)');

    const dateCell = getField(out, 'DATE');
    const monthIso = monthStartIso(dateCell);
    if (monthIso) out.Month = monthIso;

    const spendRaw = getField(out, 'SPEND');
    const baseSpend = parseFloat(String(spendRaw ?? '0').replace(/[$,]/g, '')) || 0;
    const ct = fromMaster.campaignType || getField(out, 'Campaign Type');
    let spendCleanUse = baseSpend;
    if (isAuctionPlusCampaignType(ct)) {
      const mtdSum = sumApMtdSpendForDateAndInsertionOrder(mtd, dateCell, fromMaster.nxnId);
      spendCleanUse = mtdSum > 0 ? mtdSum : baseSpend;
    }

    out['SPEND (CLEAN USE THIS)'] = spendCleanUse;
    out.SPEND_CLEAN = spendCleanUse;

    return sanitizeSheetErrors(out);
  });
}

module.exports = {
  enrichPerformanceRows,
  parseDateFlexible,
  monthStartIso,
  sumApMtdSpendForDateAndInsertionOrder,
};
