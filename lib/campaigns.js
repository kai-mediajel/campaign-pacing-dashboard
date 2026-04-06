/**
 * Computed campaigns, ROAS, summary (PLAN.md §5–6).
 */
const { store } = require('./store');
const { getField } = require('./reports');
const {
  normalizeMasterTable,
  resolveIDs,
  resolveByNxnId,
  findCampaignDatesRow,
} = require('./masterJoin');

const LIVE_STATUSES = new Set(['LIVE', 'APPROVED', 'LIVE_APPROVED']);

/** @param {number|null|undefined} ratio */
function pacingLabelFromRatio(ratio) {
  if (ratio == null || Number.isNaN(ratio)) return 'Unknown';
  if (ratio >= 0.95 && ratio <= 1.05) return 'Green';
  if ((ratio >= 0.85 && ratio < 0.95) || (ratio > 1.05 && ratio <= 1.15)) return 'Yellow';
  return 'Red';
}

/** @param {string} label */
function remarksFrom(label, ratio, campaignType) {
  const t = String(campaignType || '').toLowerCase();
  if (label === 'Green') return 'On Pace';
  if (label === 'Yellow') return ratio < 1 ? 'Slight Underpace' : 'Controlled Overpace';
  if (label === 'Red') {
    if (t.includes('variable')) return 'Controlled Underpace';
    return 'Critical';
  }
  return '—';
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
    const name = String(getField(row, 'Campaign') ?? '').trim();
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

function findNxnYesterdayRow(campaignNames, nxnYesterday) {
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
function buildOneCampaign(p, masterNorm, masterTable, datesRow, performanceData, nxnYesterday, apYtdAgg, apDailyRows) {
  const campaignName = String(getField(p, 'Campaign') ?? '').trim();
  const status = String(getField(p, 'Status') ?? '').trim();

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
  if (dashId && datesRow) {
    flightStart = parseDateCell(getField(datesRow, 'Start Date (CLEAN)'));
    flightEnd = parseDateCell(getField(datesRow, 'End Date (CLEAN)'));
  }
  if (!flightStart || !flightEnd) {
    flightEnd = parseDateCell(getField(p, 'endDate'));
    if (flightEnd) {
      flightStart = flightStart || new Date(flightEnd.getTime() - 86400000 * 30);
    }
  }

  const roasBlock = computeRoasForDashboard(dashId, flightStart, flightEnd, performanceData);

  const pacingRatio = parseFloat(String(getField(p, 'Pace (All-time)') ?? '0')) || 0;
  const pacingLabel = pacingLabelFromRatio(pacingRatio);
  const remarks = remarksFrom(pacingLabel, pacingRatio, resolved.type);

  const actualImps = parseInt(String(getField(p, 'Actual Imps') ?? '0'), 10) || 0;
  const expectedImps = parseInt(String(getField(p, 'Expected Imps') ?? '0'), 10) || 0;
  const impsLeft = parseInt(String(getField(p, 'Imps Left') ?? '0'), 10) || 0;
  const impsYesterday = parseInt(String(getField(p, 'Imps Yesterday') ?? '0'), 10) || 0;
  const dailyAvgLeft = parseInt(String(getField(p, 'Daily Avg Left') ?? '0'), 10) || 0;
  const daysLeft = parseInt(String(getField(p, 'Days Left') ?? '0'), 10) || 0;
  const daysIntoFlight = parseInt(String(getField(p, 'Days Into Flight') ?? '0'), 10) || 0;

  const shortfall = actualImps - expectedImps;
  const optimizeDailyTarget =
    shortfall < 0 ? Math.round((impsLeft + Math.abs(shortfall)) / 3) : Math.round(impsLeft / Math.max(daysLeft, 1));

  const totalBudget = actualImps + impsLeft || expectedImps || 0;
  const otiBudgetPct = totalBudget > 0 ? actualImps / totalBudget : 0;

  const namesForNxn = [campaignName, masterNorm?.dspName, masterNorm?.dashboardName].filter(Boolean);
  const nxnRow = findNxnYesterdayRow(namesForNxn, nxnYesterday);
  const nxnImpsYesterday = nxnRow
    ? parseInt(String(getField(nxnRow, 'impressions') ?? '0'), 10) || 0
    : 0;
  const nxnSpendYesterday = nxnRow
    ? parseFloat(String(getField(nxnRow, 'advertiser_invoice') ?? '0')) || 0
    : 0;

  let discrepancyPct = 0;
  if (impsYesterday > 0) {
    discrepancyPct = ((nxnImpsYesterday - impsYesterday) / impsYesterday) * 100;
  }

  const ctrRaw = getField(p, 'CTR');
  const ctr = parseFloat(String(ctrRaw ?? '0')) || 0;

  const assignee = getField(p, 'Assignee');
  const assigneeStr = assignee != null && String(assignee).trim() !== '' ? String(assignee).trim() : 'Unassigned';

  const apAgg = nxnIdStr ? apYtdAgg.get(nxnIdStr) : null;
  const apDaily = findApDailyByInsertionOrderName(masterNorm?.dspName || campaignName, apDailyRows);

  return {
    nxnId: nxnIdStr,
    dashboardId: dashId,
    campaign: campaignName,
    status,
    campaignType: resolved.type === 'unknown' ? 'unknown' : resolved.type,
    assignee: assigneeStr,
    accountManager: null,
    flightStart: flightStart ? flightStart.toISOString().slice(0, 10) : null,
    flightEnd: flightEnd ? flightEnd.toISOString().slice(0, 10) : null,
    daysInFlight: daysIntoFlight,
    daysLeft,
    daysElapsed: daysIntoFlight,
    impressionBudget: totalBudget,
    actualImps,
    expectedImps,
    impsLeft,
    impsYesterday,
    dailyAvgLeft,
    pacingPct: pacingRatio,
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
    const status = String(getField(p, 'Status') ?? '').trim().toUpperCase();
    if (statusFilter === 'live' && !LIVE_STATUSES.has(status)) continue;

    const campaignName = String(getField(p, 'Campaign') ?? '').trim();
    const rid = resolveIDs(campaignName, masterTable);
    const masterNorm =
      (rid?.nxnId ? resolveByNxnId(rid.nxnId, masterTable) : null) ||
      masterTable.find((m) => m.dashboardName === campaignName || m.dspName === campaignName) ||
      null;

    const dashId = rid?.dashId ?? masterNorm?.dashboardCampaignId;
    const datesRow = dashId ? findCampaignDatesRow(dashId, store.campaignDates) : null;

    const row = buildOneCampaign(
      p,
      masterNorm,
      masterTable,
      datesRow,
      store.performanceData,
      store.nxnYesterday,
      apYtdAgg,
      store.apNaming,
    );

    if (campaignTypeFilter) {
      const ct = String(row.campaignType || '').toLowerCase();
      const want = String(campaignTypeFilter).toLowerCase();
      if (want === 'auctionplus' || want === 'auction') {
        if (!ct.includes('auction')) continue;
      } else if (want === 'cpm') {
        if (!ct.includes('cpm')) continue;
      } else if (!ct.includes(want)) continue;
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
    const name = String(getField(row, 'Campaign') ?? '').trim();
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
  const datesRow = m.dashboardCampaignId
    ? findCampaignDatesRow(m.dashboardCampaignId, store.campaignDates)
    : null;
  const apYtdAgg = aggregateApYtdByInsertionOrder(store.nxnMtdAP);
  return buildOneCampaign(
    p,
    m,
    masterTable,
    datesRow,
    store.performanceData,
    store.nxnYesterday,
    apYtdAgg,
    store.apNaming,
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
    green: Math.round((onPace / n) * 1000) / 1000,
    yellow: Math.round((behind / n) * 1000) / 1000,
    red: Math.round((critical / n) * 1000) / 1000,
  };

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
  };
}

module.exports = {
  buildCampaignsList,
  getCampaignByNxnId,
  getSummary,
  latestPacingByCampaign,
};
