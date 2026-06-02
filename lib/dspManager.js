/**
 * DSP Manager lookup — static reference file loaded at startup.
 * Source: data/DSP-Manager.csv (right section: col 6 = campaign name, col 7 = DSP Manager)
 */
const path = require('path');
const fs = require('fs');
const { parse } = require('csv-parse/sync');

const DSP_MANAGER_FILE = path.join(__dirname, '../data/DSP-Manager.csv');

/**
 * Build a Map<lowerCaseCampaignName, managerName> from the static DSP Manager CSV.
 * The CSV has two sections side by side; the right section (cols 6 & 7) maps
 * specific campaign IDs (as named in the Dashboard / Pacing Report) to DSP Managers.
 */
function loadDspManagerLookup() {
  if (!fs.existsSync(DSP_MANAGER_FILE)) {
    console.warn('[dspManager] data/DSP-Manager.csv not found — assignees will be Unassigned');
    return new Map();
  }
  try {
    const text = fs.readFileSync(DSP_MANAGER_FILE, 'utf8');
    const rows = parse(text, { relax_column_count: true, skip_empty_lines: false, bom: true });
    const map = new Map();
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      // Right section: col 6 = campaign name/ID, col 7 = DSP Manager
      const name = String(row[6] ?? '').trim();
      const mgr  = String(row[7] ?? '').trim();
      if (name && mgr && mgr.toLowerCase() !== 'dsp manager') {
        map.set(name.toLowerCase(), mgr);
      }
    }
    console.log(`[dspManager] Loaded ${map.size} campaign→manager mappings`);
    return map;
  } catch (e) {
    console.error('[dspManager] Failed to load:', e.message);
    return new Map();
  }
}

/**
 * Resolve DSP Manager (assignee) for a campaign name.
 * Tries exact match first, then prefix match (campaign names sometimes differ by suffix date).
 * @param {string} campaignName
 * @param {Map<string, string>} dspManagerMap
 * @returns {string|null}
 */
function resolveDspManager(campaignName, dspManagerMap) {
  if (!campaignName || !dspManagerMap.size) return null;
  const needle = String(campaignName).toLowerCase().trim();
  const exact = dspManagerMap.get(needle);
  if (exact) return exact;
  // Try prefix match: campaign name in CSV may have slightly different date suffix
  for (const [key, val] of dspManagerMap) {
    // Match if one is a prefix of the other (first 40 chars)
    if (needle.startsWith(key.slice(0, 40)) || key.startsWith(needle.slice(0, 40))) {
      return val;
    }
  }
  return null;
}

module.exports = { loadDspManagerLookup, resolveDspManager };
