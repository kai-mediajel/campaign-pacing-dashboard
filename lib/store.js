/**
 * In-memory campaign data store (PLAN.md §6a).
 * Persistence can be layered in later without changing consumers.
 */
const store = {
  master: [],
  dspLookup: [],
  campaignDates: [],
  performanceData: [],
  pacingData: [],
  nxnMtdAP: [],
  apNaming: [],
  nxnYesterday: [],
  uploadLog: [],
  /** @type {{ master: string|null, dspLookup: string|null, campaignDates: string|null }} */
  biweeklyUploadedAt: {
    master: null,
    dspLookup: null,
    campaignDates: null,
  },
};

function getStoreCounts() {
  return {
    master: store.master.length,
    dspLookup: store.dspLookup.length,
    campaignDates: store.campaignDates.length,
    performanceData: store.performanceData.length,
    pacingData: store.pacingData.length,
    nxnMtdAP: store.nxnMtdAP.length,
    apNaming: store.apNaming.length,
    nxnYesterday: store.nxnYesterday.length,
    uploadLog: store.uploadLog.length,
  };
}

module.exports = { store, getStoreCounts };
