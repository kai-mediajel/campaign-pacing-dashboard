/**
 * Pacing "campaign status" for Master visibility (Nexxen: often column H; header may be "Status").
 */
const { getField } = require('./reports');

const LIVE_LIKE = new Set(['LIVE', 'APPROVED', 'LIVE_APPROVED']);
const EXCLUDED_STATUSES = new Set(['ARCHIVED']);

/**
 * Raw status cell from a pacing data row (named columns first, else 8th column / "H" by key order).
 * @param {Record<string, unknown>} pacingRow
 */
function pacingCampaignStatusFromPacingRow(pacingRow) {
  if (!pacingRow || typeof pacingRow !== 'object') return '';
  const tryNames = ['Status', 'Campaign Status', 'Line Status', 'IO Status', 'Campaign state'];
  for (const n of tryNames) {
    const v = getField(pacingRow, n);
    if (v != null && String(v).trim() !== '') return String(v).trim();
  }
  const keys = Object.keys(pacingRow).filter((k) => k !== 'dateAdded' && !String(k).startsWith('__'));
  if (keys.length > 7) {
    const v = pacingRow[keys[7]];
    if (v != null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

/**
 * Master sheet / merge: only Live-like and Paused pacing rows.
 * @param {string} raw from {@link pacingCampaignStatusFromPacingRow}
 */
function pacingStatusIsLiveOrPausedForMaster(raw) {
  const s = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  if (!s) return false;
  if (EXCLUDED_STATUSES.has(s)) return false;
  if (LIVE_LIKE.has(s)) return true;
  if (s === 'PAUSED' || s === 'PAUSE') return true;
  if (s.endsWith('_PAUSED') || s.startsWith('PAUSED_')) return true;
  return false;
}

/**
 * When pacing is loaded: hide master rows tied to a pacing row whose status is not Live/Paused.
 * Rows with no pacing match, blank campaign name, or unreadable status stay visible.
 * @param {Record<string, unknown>} masterRow
 * @param {Map<string, Record<string, unknown>>|null|undefined} pacingByCampaignName
 */
function masterRowShownWithPacingLivePausedFilter(masterRow, pacingByCampaignName) {
  if (!pacingByCampaignName || pacingByCampaignName.size === 0) return true;
  const name = String(getField(masterRow, 'Dashboard Campaign Names') ?? '').trim();
  if (!name) return true;
  const pRow = pacingByCampaignName.get(name);
  if (!pRow) return true;
  const raw = pacingCampaignStatusFromPacingRow(pRow);
  if (!raw) return true;
  return pacingStatusIsLiveOrPausedForMaster(raw);
}

/**
 * Pacing ratio bands — decimal form (0.95 = 95%).
 * Red (Critical): below 89% or above 108%.
 * Green (On Pace): 95%–102% inclusive.
 * Yellow (Needs attention): 89% up to below 95%, or above 102% up to 108%.
 */
const PACING_BANDS = {
  criticalBelow: 0.89,
  criticalAbove: 1.08,
  greenMin: 0.95,
  greenMax: 1.02,
};

/**
 * Green / Yellow / Red from a pacing ratio (Current Flight NXN Pacing or Pace fallback).
 * @param {number|null|undefined} ratio
 * @returns {'Green'|'Yellow'|'Red'|'Unknown'}
 */
function pacingLabelFromRatio(ratio) {
  if (ratio == null || Number.isNaN(ratio)) return 'Unknown';
  const { criticalBelow, criticalAbove, greenMin, greenMax } = PACING_BANDS;
  if (ratio < criticalBelow || ratio > criticalAbove) return 'Red';
  if (ratio >= greenMin && ratio <= greenMax) return 'Green';
  return 'Yellow';
}

/** User-facing status text for a pacing label. */
function remarksFromPacingLabel(label) {
  if (label === 'Green') return 'On Pace';
  if (label === 'Yellow') return 'Needs attention';
  if (label === 'Red') return 'Critical';
  return '—';
}

module.exports = {
  pacingCampaignStatusFromPacingRow,
  pacingStatusIsLiveOrPausedForMaster,
  masterRowShownWithPacingLivePausedFilter,
  pacingLabelFromRatio,
  remarksFromPacingLabel,
  PACING_BANDS,
  LIVE_LIKE,
  EXCLUDED_STATUSES,
};
