/**
 * In-memory campaign data store (PLAN.md §6a).
 * Persistence can be layered in later without changing consumers.
 */
const store = {
  master: [],
  dspLookup: [],
  performanceData: [],
  pacingData: [],
  nxnMtdAP: [],
  apNaming: [],
  nxnYesterday: [],
  cpmBudgets: [],       // CPM Campaign Budgets inc AV — flight dates + expected imps
  apBudgets: [],        // AuctionPlus Campaign Budgets inc AV — spend-based pacing (BP)
  rawDspLookup: [],     // Raw rows from last DSP Lookup upload (before syncDspLookupFromStore collapses them)
  uploadLog: [],
  /** @type {{ master: string|null, dspLookup: string|null, cpmBudgets: string|null, apBudgets: string|null }} */
  biweeklyUploadedAt: {
    master: null,
    dspLookup: null,
    cpmBudgets: null,
    apBudgets: null,
  },
  /** @type {{ at: string, ok: boolean, trigger?: string, message?: string, error?: string, results: unknown[] }|null} */
  lastGmailPull: null,
  /** @type {{ scheduled: boolean, expr: string, timezone: string, reason?: string }|null} */
  gmailCronMeta: null,
  /** @type {{ at: string, ok: boolean, trigger?: string, message?: string, error?: string, results: unknown[], folderId?: string|null }|null} */
  lastDrivePull: null,
  /** @type {{ scheduled: boolean, expr: string, timezone: string, reason?: string }|null} */
  driveCronMeta: null,
  /** @type {Record<string, string>} fileId → modifiedTime (RFC3339) last successfully ingested */
  driveFileVersions: {},
};

function getStoreCounts() {
  return {
    master: store.master.length,
    dspLookup: store.dspLookup.length,
    performanceData: store.performanceData.length,
    pacingData: store.pacingData.length,
    nxnMtdAP: store.nxnMtdAP.length,
    apNaming: store.apNaming.length,
    nxnYesterday: store.nxnYesterday.length,
    cpmBudgets: store.cpmBudgets.length,
    apBudgets: store.apBudgets.length,
    uploadLog: store.uploadLog.length,
  };
}

module.exports = { store, getStoreCounts };
