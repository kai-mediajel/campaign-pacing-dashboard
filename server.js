require('dotenv').config();

const express = require('express');
const path = require('path');
const fs = require('fs');
const cron = require('node-cron');
const multer = require('multer');
const { store, getStoreCounts } = require('./lib/store');
const { ingestReport, refreshMasterFromPulledData } = require('./lib/ingest');
const { buildCampaignsList, getCampaignByNxnId, getSummary } = require('./lib/campaigns');

const app = express();
const PORT = process.env.PORT || 3000;
const startTime = Date.now();

// In-memory store for uploaded performance data (overrides mock data when present)
let uploadedPerformance = null;

const upload = multer({ storage: multer.memoryStorage() });

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});
// Allow dashboard opened from file:// or another dev port to call localhost:3000 APIs
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  const reqHdrs = req.headers['access-control-request-headers'];
  res.setHeader('Access-Control-Allow-Headers', reqHdrs || 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '25mb' }));
// API routes must be registered before express.static so /api/* is never served as a static file.

// Campaign performance: mock data for pacing & ROAS (YTD, life, current, weekly, monthly)
function getMockCampaignPerformance() {
  const campaignStart = new Date('2024-06-15');
  const now = new Date();

  const fmt = (n) => (typeof n === 'number' && !Number.isInteger(n)) ? n.toFixed(2) : n;
  const fmtCurrency = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const roas = (revenue, spend) => spend > 0 ? (revenue / spend) : 0;
  const pacingPct = (actual, target) => target > 0 ? Math.round((actual / target) * 100) : 0;

  // Monthly breakdown (last 6 months + current)
  const months = [];
  const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    if (d < campaignStart) continue;
    const imp = 120000 + Math.floor(Math.random() * 80000);
    const spend = 4000 + Math.random() * 3000;
    const rev = spend * (2.2 + Math.random() * 1.5);
    months.push({
      period: `${monthNames[d.getMonth()]} ${d.getFullYear()}`,
      impressions: imp,
      impressionTarget: Math.round(imp * (0.85 + Math.random() * 0.25)),
      spend: Math.round(spend * 100) / 100,
      revenue: Math.round(rev * 100) / 100,
      roas: fmt(roas(rev, spend)),
      pacingPct: pacingPct(imp, Math.round(imp * 0.95)),
    });
  }

  // Weekly breakdown (last 8 weeks)
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const start = new Date(now);
    start.setDate(start.getDate() - start.getDay() - 7 * i);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    if (end < campaignStart) continue;
    const imp = 25000 + Math.floor(Math.random() * 15000);
    const spend = 800 + Math.random() * 600;
    const rev = spend * (2 + Math.random() * 1.8);
    weeks.push({
      weekStart: start.toISOString().slice(0, 10),
      weekEnd: end.toISOString().slice(0, 10),
      label: `${start.toLocaleDateString('en-US', { month: 'short' })} ${start.getDate()} – ${end.getDate()}`,
      impressions: imp,
      impressionTarget: Math.round(imp * (0.9 + Math.random() * 0.15)),
      spend: Math.round(spend * 100) / 100,
      revenue: Math.round(rev * 100) / 100,
      roas: fmt(roas(rev, spend)),
      pacingPct: pacingPct(imp, Math.round(imp * 0.98)),
    });
  }

  const ytdImpressions = 580000;
  const ytdTarget = 520000;
  const ytdSpend = 28500;
  const ytdRevenue = 79800;
  const lifeImpressions = 920000;
  const lifeTarget = 880000;
  const lifeSpend = 45200;
  const lifeRevenue = 128400;
  const currentImpressions = 72000;
  const currentTarget = 75000;
  const currentSpend = 3200;
  const currentRevenue = 9600;

  return {
    campaignName: 'Q4 Brand Campaign',
    campaignStartDate: campaignStart.toISOString().slice(0, 10),
    asOf: now.toISOString(),
    ytd: {
      impressions: ytdImpressions,
      impressionTarget: ytdTarget,
      pacingPct: pacingPct(ytdImpressions, ytdTarget),
      spend: ytdSpend,
      revenue: ytdRevenue,
      roas: fmt(roas(ytdRevenue, ytdSpend)),
      spendFormatted: fmtCurrency(ytdSpend),
      revenueFormatted: fmtCurrency(ytdRevenue),
    },
    lifeOfCampaign: {
      impressions: lifeImpressions,
      impressionTarget: lifeTarget,
      pacingPct: pacingPct(lifeImpressions, lifeTarget),
      spend: lifeSpend,
      revenue: lifeRevenue,
      roas: fmt(roas(lifeRevenue, lifeSpend)),
      spendFormatted: fmtCurrency(lifeSpend),
      revenueFormatted: fmtCurrency(lifeRevenue),
    },
    current: {
      periodLabel: `${monthNames[now.getMonth()]} 1 – ${now.getDate()}, ${now.getFullYear()}`,
      impressions: currentImpressions,
      impressionTarget: currentTarget,
      pacingPct: pacingPct(currentImpressions, currentTarget),
      spend: currentSpend,
      revenue: currentRevenue,
      roas: fmt(roas(currentRevenue, currentSpend)),
      spendFormatted: fmtCurrency(currentSpend),
      revenueFormatted: fmtCurrency(currentRevenue),
    },
    weekly: weeks,
    monthly: months,
  };
}

// Returns uploaded data if available, otherwise falls back to mock data
function getCampaignPerformance() {
  if (uploadedPerformance) {
    return uploadedPerformance;
  }
  return getMockCampaignPerformance();
}

// API: current campaign performance
app.get('/api/campaign-performance', (req, res) => {
  res.json(getCampaignPerformance());
});

// API: upload reports — CSV/XLSX auto-detect, or legacy JSON campaign-performance export
app.post('/api/upload', upload.single('file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded. Please choose a file.' });
    }

    const result = ingestReport(req.file.buffer, req.file.originalname);
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.error || 'Upload failed.' });
    }

    if (result.legacyJson) {
      uploadedPerformance = result.legacyJson;
    }

    return res.json({
      ok: true,
      reportType: result.reportType,
      rowCount: result.rowCount,
      uploadedAt: result.uploadedAt,
      message:
        result.reportType === 'LEGACY_JSON'
          ? 'Campaign JSON data uploaded and will now be used instead of mock data.'
          : `Report processed and stored (${result.reportType}).`,
    });
  } catch (err) {
    console.error('Failed to process uploaded file:', err);
    return res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Upload failed.',
    });
  }
});

// Campaign pacing API (PLAN.md §6g)
app.get('/api/campaigns', (req, res) => {
  try {
    const statusFilter = req.query.status === 'all' ? 'all' : 'live';
    const campaignTypeFilter = req.query.type ? String(req.query.type) : undefined;
    const list = buildCampaignsList({ statusFilter, campaignTypeFilter });
    res.json(list);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build campaigns.' });
  }
});

app.get('/api/campaign/:nxnId', (req, res) => {
  try {
    const c = getCampaignByNxnId(req.params.nxnId);
    if (!c) return res.status(404).json({ error: 'Campaign not found.' });
    res.json(c);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load campaign.' });
  }
});

app.get('/api/summary', (req, res) => {
  try {
    res.json(getSummary());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build summary.' });
  }
});

app.get('/api/upload-status', (req, res) => {
  res.json({
    uploadLog: store.uploadLog,
    biweeklyUploadedAt: store.biweeklyUploadedAt,
  });
});

app.get('/api/gmail-status', (req, res) => {
  const credPath = path.join(__dirname, 'credentials.json');
  const tokenPath = path.join(__dirname, 'token.json');
  const credentials = fs.existsSync(credPath);
  const token = fs.existsSync(tokenPath);
  const { SEARCH_QUERIES } = require('./lib/gmail');
  const dailyDisabled = process.env.GMAIL_DISABLE_AUTO_PULL === '1';
  const dailyCron = process.env.GMAIL_DAILY_CRON || '0 7 * * *';
  const dailyTz = process.env.GMAIL_DAILY_TIMEZONE || 'America/Los_Angeles';
  const cronExpressionValid = cron.validate(dailyCron);
  res.json({
    credentials,
    token,
    configured: credentials && token,
    lastPull: store.lastGmailPull,
    cronMeta: store.gmailCronMeta,
    /** @deprecated interval pull — use dailyPull */
    autoPullMinutes: null,
    dailyPull: {
      enabled: !dailyDisabled,
      cron: dailyCron,
      timezone: dailyTz,
      cronExpressionValid,
      label: 'Daily automated pull at 7:00 AM Pacific (America/Los_Angeles); DST handled automatically.',
    },
    queries: SEARCH_QUERIES,
  });
});

app.post('/api/gmail-pull', async (req, res) => {
  try {
    const { pullAllDailyReports } = require('./lib/gmail');
    const result = await pullAllDailyReports();
    res.status(200).json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Gmail pull failed.',
      results: [],
    });
  }
});

app.get('/api/drive-status', (req, res) => {
  const { getTokenScopeStatus, DRIVE_INSUFFICIENT_SCOPE_MESSAGE } = require('./lib/gmail');
  const credPath = path.join(__dirname, 'credentials.json');
  const tokenPath = path.join(__dirname, 'token.json');
  const credentials = fs.existsSync(credPath);
  const token = fs.existsSync(tokenPath);
  const { getConfiguredDriveFolderIds } = require('./lib/drive');
  const folderId = (process.env.DRIVE_REPORT_FOLDER_ID || '').trim();
  const cpmBudgetsFolderId = (process.env.DRIVE_CPM_BUDGETS_FOLDER_ID || '').trim();
  const apBudgetsFolderId  = (process.env.DRIVE_AP_BUDGETS_FOLDER_ID  || '').trim();
  const driveFolders = getConfiguredDriveFolderIds();
  const dailyDisabled = process.env.DRIVE_DISABLE_AUTO_PULL === '1';
  const dailyCron = process.env.DRIVE_DAILY_CRON || '30 9 * * *';
  const dailyTz = process.env.DRIVE_DAILY_TIMEZONE || 'America/Los_Angeles';
  const cronExpressionValid = cron.validate(dailyCron);
  const noFolder = driveFolders.length === 0;
  res.json({
    credentials,
    token,
    configured: credentials && token,
    folderId: folderId || null,
    cpmBudgetsFolderId: cpmBudgetsFolderId || null,
    apBudgetsFolderId: apBudgetsFolderId || null,
    driveFolders,
    folderConfigured: !noFolder,
    lastPull: store.lastDrivePull,
    cronMeta: store.driveCronMeta,
    dailyPull: {
      enabled: !dailyDisabled && !noFolder,
      cron: dailyCron,
      timezone: dailyTz,
      cronExpressionValid,
      label: 'Default 9:30 AM Pacific. Pulls all reports from the configured Drive folder(s).',
      expectedReports: [
        { type: 'PACING',       label: 'Pacing Report' },
        { type: 'PERFORMANCE',  label: 'Performance Report' },
        { type: 'MASTER',       label: 'MASTER CAMPAIGN ID JOIN LOOKUP' },
        { type: 'CPM_BUDGETS',  label: 'CPM Campaign Budgets inc AV' },
        { type: 'AP_BUDGETS',   label: 'AuctionPlus Campaign Budgets inc AV' },
      ],
    },
    skipUnchanged: process.env.DRIVE_SKIP_UNCHANGED !== '0',
    oauthScopes: getTokenScopeStatus(),
    reauthDriveHint: DRIVE_INSUFFICIENT_SCOPE_MESSAGE,
  });
});

app.post('/api/drive-pull', async (req, res) => {
  try {
    const { pullReportsFromDriveFolder } = require('./lib/drive');
    const { folderId, force } = req.body || {};
    const result = await pullReportsFromDriveFolder({
      folderId: folderId != null && String(folderId).trim() !== '' ? String(folderId).trim() : undefined,
      force: force === true,
    });
    res.status(200).json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Drive pull failed.',
      results: [],
    });
  }
});

const DEFAULT_MASTER_HEADERS = [
  'Dashboard Campaign Names',
  'DSP Insertion Order Names',
  'Dashboard Campaign ID',
  'DSP Insertion Order ID',
  'Campaign Start Date',
  'Campaign End Date',
  'Campaign Type',
  'Notes',
];

function buildMasterHeaders(rows) {
  const headerSet = new Set(DEFAULT_MASTER_HEADERS);
  for (const r of rows) {
    if (r && typeof r === 'object' && !Array.isArray(r)) {
      for (const k of Object.keys(r)) headerSet.add(k);
    }
  }
  const rest = [...headerSet].filter((h) => !DEFAULT_MASTER_HEADERS.includes(h)).sort();
  return [...DEFAULT_MASTER_HEADERS.filter((h) => headerSet.has(h)), ...rest];
}

/** RFC 4180-style CSV (Excel-friendly) */
function masterToCsv(rows, headers) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [headers.map(esc).join(',')];
  for (const r of rows) {
    lines.push(headers.map((h) => esc(r && Object.prototype.hasOwnProperty.call(r, h) ? r[h] : '')).join(','));
  }
  return lines.join('\r\n');
}

app.get('/api/master-export', (req, res) => {
  try {
    const rows = store.master;
    const headers = buildMasterHeaders(rows);
    const csv = masterToCsv(rows, headers);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="master-campaign-join.csv"');
    res.send('\ufeff' + csv);
  } catch (err) {
    console.error(err);
    res.status(500).send('Failed to export MASTER.');
  }
});

app.get('/api/master', (req, res) => {
  try {
    const { latestPacingByCampaign } = require('./lib/campaigns');
    const { masterRowShownWithPacingLivePausedFilter } = require('./lib/pacingStatus');
    const rows = store.master;
    const headers = buildMasterHeaders(rows);
    const pacingMap = latestPacingByCampaign(store.pacingData);
    const rowPacingVisible = rows.map((r) => masterRowShownWithPacingLivePausedFilter(r, pacingMap));
    res.json({
      rows,
      headers,
      rowCount: rows.length,
      lastUpdatedAt: store.biweeklyUploadedAt.master,
      rowPacingVisible,
      pacingFilter: {
        active: pacingMap.size > 0,
        description:
          'When Pacing is loaded, the Master table hides rows whose Pacing status (column H / "Status") is not Live or Paused. Toggle below to show all.',
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read MASTER.' });
  }
});

app.post('/api/master', (req, res) => {
  try {
    const { rows } = req.body || {};
    if (!Array.isArray(rows)) {
      return res.status(400).json({ ok: false, error: 'Body must include a "rows" array.' });
    }
    if (rows.length > 25000) {
      return res.status(400).json({ ok: false, error: 'Too many rows (max 25000).' });
    }
    const { canonicalizeMasterUploadRow, dedupeMasterRowsByCampaignName } = require('./lib/masterJoin');
    const sanitized = dedupeMasterRowsByCampaignName(
      rows.map((r, i) => {
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          throw new Error(`Row ${i + 1} must be a plain object.`);
        }
        return canonicalizeMasterUploadRow({ ...r });
      }),
    );
    const uploadedAt = new Date().toISOString();
    store.master = sanitized;
    refreshMasterFromPulledData();
    store.uploadLog.push({
      filename: 'MASTER (dashboard editor)',
      type: 'MASTER',
      uploadedAt,
      rowCount: sanitized.length,
      status: 'ok',
    });
    res.json({
      ok: true,
      rowCount: sanitized.length,
      uploadedAt,
      headers: buildMasterHeaders(sanitized),
    });
  } catch (err) {
    console.error(err);
    const msg = err instanceof Error ? err.message : 'Save failed.';
    res.status(400).json({ ok: false, error: msg });
  }
});

const CPM_BUDGET_PREFERRED_HEADERS = [
  'Helper',
  'Campaign',
  'IO Planned Impressions (Total By Campaign from Budget Tracker)',
  'AV + Incident Imps (Total By Campaign From Budget Tracker)',
  'Total Budget',
  'Current Flight Date Start Date',
  'Current Flight Date End Date',
  'IO Planned Impressions (Current Flight from Budget Tracker)',
  'AV + Incident Imps (Current Flight From Budget Tracker)',
  'Total Current Flight Budget',
];

function buildCpmBudgetHeaders(rows) {
  const headerSet = new Set();
  const seenOrder = [];
  for (const r of rows || []) {
    if (!r || typeof r !== 'object') continue;
    for (const k of Object.keys(r)) {
      const key = String(k).trim();
      if (!key || headerSet.has(key)) continue;
      headerSet.add(key);
      seenOrder.push(key);
    }
  }
  const front = CPM_BUDGET_PREFERRED_HEADERS.filter((h) => headerSet.has(h));
  const rest = seenOrder.filter((h) => !front.includes(h));
  return [...front, ...rest];
}

// CPM Campaign Budgets — read/save (mirrors /api/master pattern)
app.get('/api/cpm-budgets', (req, res) => {
  const rows = store.cpmBudgets || [];
  const headers = buildCpmBudgetHeaders(rows);
  res.json({ rows, headers, rowCount: rows.length, lastUpdatedAt: store.biweeklyUploadedAt.cpmBudgets });
});

app.post('/api/cpm-budgets', (req, res) => {
  try {
    const { rows } = req.body || {};
    if (!Array.isArray(rows)) return res.status(400).json({ ok: false, error: 'Body must include a "rows" array.' });
    store.cpmBudgets = rows;
    const uploadedAt = new Date().toISOString();
    store.biweeklyUploadedAt.cpmBudgets = uploadedAt;
    const savedRows = store.cpmBudgets;
    const headers = buildCpmBudgetHeaders(savedRows);
    store.uploadLog.push({ filename: 'CPM Budgets (dashboard editor)', type: 'CPM_BUDGETS', uploadedAt, rowCount: savedRows.length, status: 'ok' });
    res.json({ ok: true, rowCount: savedRows.length, headers, uploadedAt });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Save failed.' });
  }
});

// Simple health check
app.get('/api/health', (req, res) => {
  res.json({
    healthy: true,
    hasUploadedData: !!uploadedPerformance,
    storeStatus: getStoreCounts(),
    apis: {
      drivePull: true,
      revision: '2026-05-drive',
    },
  });
});

// Debug: inspect raw DSP lookup column headers + master/DSP name match analysis
app.get('/api/dsp-debug', (req, res) => {
  const { getField } = require('./lib/reports');
  const raw = store.rawDspLookup || [];
  const synced = store.dspLookup || [];

  // Build set of DSP insertion_order_name values (lowercased)
  const dspNameSet = new Set(raw.map(r => String(r.insertion_order_name ?? '').trim().toLowerCase()));

  // Check each master row: does its Dashboard Campaign Names match any DSP name?
  const masterAnalysis = (store.master || []).map(row => {
    const dashName = String(row['Dashboard Campaign Names'] ?? '').trim();
    const dspId = String(row['DSP Insertion Order ID'] ?? '').trim();
    const dashId = String(row['Dashboard Campaign ID'] ?? '').trim();
    const matched = dspNameSet.has(dashName.toLowerCase());
    return { dashName, dspId, dashId, dspMatched: matched };
  });

  const missing = masterAnalysis.filter(r => !r.dspId);
  const missingWithMatch = missing.filter(r => r.dspMatched);
  const missingNoMatch = missing.filter(r => !r.dspMatched);

  // Performance headers
  const perfHeaders = store.performanceData && store.performanceData.length
    ? Object.keys(store.performanceData[0])
    : [];

  res.json({
    rawCount: raw.length,
    syncedCount: synced.length,
    rawHeaders: raw.length ? Object.keys(raw[0]) : [],
    rawSample: raw.slice(0, 3),
    masterTotal: (store.master || []).length,
    masterWithDspId: masterAnalysis.filter(r => r.dspId).length,
    masterWithDashId: masterAnalysis.filter(r => r.dashId).length,
    missingDspId: missing.length,
    missingWithDspMatch: missingWithMatch.length,
    missingWithDspMatchSample: missingWithMatch.slice(0, 5),
    missingNoMatchSample: missingNoMatch.slice(0, 10).map(r => r.dashName),
    dspNameSample: [...dspNameSet].slice(0, 5),
    perfHeaders,
    perfSample: (store.performanceData || []).slice(0, 2),
  });
});

// Debug: inspect live store and join resolution
app.get('/api/debug', (req, res) => {
  const { normalizeMasterTable, resolveIDs } = require('./lib/masterJoin');
  const masterTable = normalizeMasterTable(store.master);
  const firstMasterRaw = store.master.slice(0, 2);
  const firstMasterNorm = masterTable.slice(0, 2);
  const firstPacing = store.pacingData.slice(0, 2);
  const firstPacingCampaignName = firstPacing.length
    ? String(Object.values(firstPacing[0])[0] ?? Object.entries(firstPacing[0]).find(([k]) => k.toLowerCase().includes('campaign'))?.[1] ?? '?')
    : null;
  const pacingKeys = firstPacing.length ? Object.keys(firstPacing[0]) : [];
  const masterKeys = store.master.length ? Object.keys(store.master[0]) : [];
  const sampleResolve = firstPacing.length
    ? (() => {
        const { getField } = require('./lib/reports');
        const name = String(getField(firstPacing[0], 'Campaign') ?? '').trim();
        return { name, result: resolveIDs(name, masterTable) };
      })()
    : null;
  res.json({
    storeCounts: getStoreCounts(),
    masterTableLength: masterTable.length,
    masterKeys,
    firstMasterRaw,
    firstMasterNorm,
    pacingKeys,
    firstPacing,
    sampleResolve,
  });
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 404 — never send HTML for unknown /api/* (clients expect JSON)
app.use((req, res) => {
  const pathname = (req.originalUrl || req.url || '').split('?')[0];
  if (pathname.startsWith('/api')) {
    return res.status(404).json({ error: 'Not found', path: pathname });
  }
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

/**
 * Daily Gmail import at 7:00 AM America/Los_Angeles (Pacific — DST automatic).
 * Override: GMAIL_DAILY_CRON (default `0 7 * * *`), GMAIL_DAILY_TIMEZONE, or GMAIL_DISABLE_AUTO_PULL=1.
 */
function scheduleGmailDailyPull() {
  const tz = process.env.GMAIL_DAILY_TIMEZONE || 'America/Los_Angeles';
  const expr = process.env.GMAIL_DAILY_CRON || '0 7 * * *';
  if (process.env.GMAIL_DISABLE_AUTO_PULL === '1') {
    store.gmailCronMeta = { scheduled: false, expr, timezone: tz, reason: 'disabled' };
    console.log('  Gmail daily pull: disabled (GMAIL_DISABLE_AUTO_PULL=1)');
    return;
  }
  if (!cron.validate(expr)) {
    store.gmailCronMeta = { scheduled: false, expr, timezone: tz, reason: 'invalid_cron' };
    console.error(`  Gmail daily pull: NOT scheduled — invalid cron expression "${expr}" (fix GMAIL_DAILY_CRON)`);
    return;
  }
  let locked = false;
  cron.schedule(
    expr,
    async () => {
      if (locked) {
        console.warn('[gmail daily pull] skipped — previous run still in progress');
        return;
      }
      locked = true;
      try {
        const { pullAllDailyReports } = require('./lib/gmail');
        const r = await pullAllDailyReports({ trigger: 'cron' });
        const line =
          `[gmail daily pull] ${new Date().toISOString()} ` +
          `trigger=cron ok=${r.ok} ` +
          (r.error || r.message || '').slice(0, 300);
        console.log(line);
        if (r.results && r.results.length) {
          const bits = r.results.map((x) => {
            const id = x.type || '?';
            if (x.skipped) return `${id}:skipped`;
            if (x.ok) return `${id}:ok`;
            return `${id}:${(x.error || 'fail').toString().slice(0, 80)}`;
          });
          console.log(`  [gmail daily pull] detail: ${bits.join(' | ')}`);
        }
      } catch (e) {
        console.error('[gmail daily pull]', e);
      } finally {
        locked = false;
      }
    },
    { scheduled: true, timezone: tz },
  );
  store.gmailCronMeta = { scheduled: true, expr, timezone: tz };
  console.log(`  Gmail daily pull: scheduled "${expr}" (${tz}) — server must stay running at fire time`);
}

/**
 * Drive folder reports: DRIVE_REPORT_FOLDER_ID, DRIVE_DAILY_CRON (default 30 9 * * *), DRIVE_DISABLE_AUTO_PULL=1.
 */
function scheduleDriveDailyPull() {
  const { getConfiguredDriveFolderIds } = require('./lib/drive');
  const tz = process.env.DRIVE_DAILY_TIMEZONE || 'America/Los_Angeles';
  const expr = process.env.DRIVE_DAILY_CRON || '30 9 * * *';
  const driveFolders = getConfiguredDriveFolderIds();
  if (!driveFolders.length) {
    store.driveCronMeta = { scheduled: false, expr, timezone: tz, reason: 'no_folder' };
    console.log(
      '  Drive folder pull: not scheduled — set DRIVE_REPORT_FOLDER_ID and/or DRIVE_CPM_BUDGETS_FOLDER_ID',
    );
    return;
  }
  if (process.env.DRIVE_DISABLE_AUTO_PULL === '1') {
    store.driveCronMeta = { scheduled: false, expr, timezone: tz, reason: 'disabled' };
    console.log('  Drive folder pull: disabled (DRIVE_DISABLE_AUTO_PULL=1)');
    return;
  }
  if (!cron.validate(expr)) {
    store.driveCronMeta = { scheduled: false, expr, timezone: tz, reason: 'invalid_cron' };
    console.error(`  Drive folder pull: NOT scheduled — invalid cron "${expr}" (fix DRIVE_DAILY_CRON)`);
    return;
  }
  let locked = false;
  cron.schedule(
    expr,
    async () => {
      if (locked) {
        console.warn('[drive folder pull] skipped — previous run still in progress');
        return;
      }
      locked = true;
      try {
        const { pullReportsFromDriveFolder } = require('./lib/drive');
        const r = await pullReportsFromDriveFolder({ trigger: 'cron' });
        const line =
          `[drive folder pull] ${new Date().toISOString()} ` +
          `trigger=cron ok=${r.ok} ` +
          (r.error || r.message || '').slice(0, 300);
        console.log(line);
      } catch (e) {
        console.error('[drive folder pull]', e);
      } finally {
        locked = false;
      }
    },
    { scheduled: true, timezone: tz },
  );
  store.driveCronMeta = { scheduled: true, expr, timezone: tz, folders: driveFolders };
  const folderSummary = driveFolders.map((f) => `${f.role}:${f.id.slice(0, 10)}…`).join(', ');
  console.log(`  Drive folder pull: scheduled "${expr}" (${tz}) — ${folderSummary}`);
}

/**
 * On server start: pull Gmail daily reports and Drive folder reports (unless disabled).
 * Runs after listen so the dashboard is reachable; data fills in within seconds.
 */
async function runStartupReportPulls() {
  if (process.env.DISABLE_STARTUP_PULL === '1') {
    console.log('  Startup report pull: disabled (DISABLE_STARTUP_PULL=1)');
    return;
  }

  const credPath = path.join(__dirname, 'credentials.json');
  const tokenPath = path.join(__dirname, 'token.json');
  const hasOAuth = fs.existsSync(credPath) && fs.existsSync(tokenPath);

  if (process.env.GMAIL_DISABLE_AUTO_PULL !== '1') {
    if (!hasOAuth) {
      console.log('  Startup Gmail pull: skipped — add credentials.json and run npm run gmail-auth');
    } else {
      try {
        console.log('[startup] Pulling Gmail reports…');
        const { pullAllDailyReports } = require('./lib/gmail');
        const r = await pullAllDailyReports({ trigger: 'startup' });
        console.log(`[startup] Gmail: ok=${r.ok} — ${(r.message || r.error || 'done').slice(0, 200)}`);
        if (r.results && r.results.length) {
          const bits = r.results.map((x) => {
            const id = x.type || '?';
            if (x.skipped) return `${id}:skipped`;
            if (x.ok) return `${id}:ok(${x.rowCount ?? 0})`;
            return `${id}:fail`;
          });
          console.log(`[startup] Gmail detail: ${bits.join(' | ')}`);
        }
      } catch (e) {
        console.error('[startup] Gmail pull failed:', e instanceof Error ? e.message : e);
      }
    }
  } else {
    console.log('  Startup Gmail pull: skipped (GMAIL_DISABLE_AUTO_PULL=1)');
  }

  if (process.env.DRIVE_DISABLE_AUTO_PULL !== '1') {
    try {
      const { pullReportsFromDriveFolder, getConfiguredDriveFolderIds } = require('./lib/drive');
      const folders = getConfiguredDriveFolderIds();
      if (!folders.length) {
        console.log('  Startup Drive pull: skipped — set DRIVE_REPORT_FOLDER_ID and/or DRIVE_CPM_BUDGETS_FOLDER_ID');
      } else if (!hasOAuth) {
        console.log('  Startup Drive pull: skipped — OAuth not configured');
      } else {
        console.log('[startup] Pulling Drive reports…');
        const r = await pullReportsFromDriveFolder({ trigger: 'startup' });
        console.log(`[startup] Drive: ok=${r.ok} — ${(r.message || r.error || 'done').slice(0, 200)}`);
      }
    } catch (e) {
      console.error('[startup] Drive pull failed:', e instanceof Error ? e.message : e);
    }
  } else {
    console.log('  Startup Drive pull: skipped (DRIVE_DISABLE_AUTO_PULL=1)');
  }
}

// Restore persisted store data (AP YTD, Performance, Pacing) from cache files
function loadPersistedStoreData() {
  const { store } = require('./lib/store');
  const dataDir = path.join(__dirname, 'data');
  const caches = [
    { file: 'cache-master.json',      key: 'master',          label: 'Master Campaign Lookup' },
    { file: 'cache-ap-ytd.json',      key: 'nxnMtdAP',       label: 'AP Campaigns YTD' },
    { file: 'cache-performance.json', key: 'performanceData', label: 'Performance' },
    { file: 'cache-pacing.json',      key: 'pacingData',      label: 'Pacing' },
  ];
  for (const { file, key, label } of caches) {
    const filePath = path.join(dataDir, file);
    if (!fs.existsSync(filePath)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(data) && data.length) {
        store[key] = data;
        console.log(`[startup] Restored ${label}: ${data.length} rows from cache`);
      }
    } catch (e) {
      console.warn(`[startup] Could not restore ${label}: ${e.message}`);
    }
  }
}

// Auto-load static reference files from data/ at startup
function autoLoadReferenceFiles() {
  const { ingestReport } = require('./lib/ingest');
  const dataDir = path.join(__dirname, 'data');
  const files = [
    { name: 'CPM-Budgets.csv', label: 'CPM Budgets' },
    { name: 'AP-Budgets.csv',  label: 'AuctionPlus Budgets' },
  ];
  for (const { name, label } of files) {
    const filePath = path.join(dataDir, name);
    if (!fs.existsSync(filePath)) continue;
    try {
      const buffer = fs.readFileSync(filePath);
      const result = ingestReport(buffer, name);
      if (result.ok) {
        console.log(`[startup] Auto-loaded ${label}: ${result.rowCount} rows (${result.reportType})`);
      } else {
        console.warn(`[startup] Could not load ${label}: ${result.error}`);
      }
    } catch (e) {
      console.warn(`[startup] Error loading ${label}: ${e.message}`);
    }
  }
}

// Start server
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
  console.log(`  Dashboard: http://localhost:${PORT}/`);
  console.log(`  APIs:      /api/campaigns /api/summary /api/master /api/master-export /api/upload /api/upload-status /api/gmail-pull /api/drive-status /api/drive-pull`);
  loadPersistedStoreData();
  autoLoadReferenceFiles();
  scheduleGmailDailyPull();
  scheduleDriveDailyPull();
  runStartupReportPulls().catch((e) => {
    console.error('[startup] Report pull error:', e instanceof Error ? e.message : e);
  });
});
