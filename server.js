const express = require('express');
const path = require('path');
const multer = require('multer');
const { store, getStoreCounts } = require('./lib/store');
const { ingestReport } = require('./lib/ingest');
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
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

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

app.post('/api/gmail-pull', async (req, res) => {
  try {
    const { pullAllDailyReports } = require('./lib/gmail');
    const result = await pullAllDailyReports();
    const status = result.ok ? 200 : 503;
    res.status(status).json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Gmail pull failed.',
      results: [],
    });
  }
});

// Simple health check
app.get('/api/health', (req, res) => {
  res.json({
    healthy: true,
    hasUploadedData: !!uploadedPerformance,
    storeStatus: getStoreCounts(),
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

// Start server
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
  console.log(`  Dashboard: http://localhost:${PORT}/`);
  console.log(`  APIs:      /api/campaigns /api/summary /api/upload /api/upload-status /api/gmail-pull`);
});
