/**
 * Gmail automation (PLAN.md §9). Requires credentials.json + token.json in project root.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/**
 * @returns {Promise<{ ok: boolean, error?: string, results?: Array<{ type: string, filename?: string, rowCount?: number, skipped?: boolean }> }>}
 */
async function pullAllDailyReports() {
  const credPath = path.join(ROOT, 'credentials.json');
  const tokenPath = path.join(ROOT, 'token.json');
  if (!fs.existsSync(credPath)) {
    return {
      ok: false,
      error:
        'Gmail is not configured. Add credentials.json (OAuth desktop client) to the project root.',
      results: [],
    };
  }
  if (!fs.existsSync(tokenPath)) {
    return {
      ok: false,
      error: 'Add token.json after completing a one-time OAuth flow (see README).',
      results: [],
    };
  }

  let google;
  try {
    ({ google } = require('googleapis'));
  } catch {
    return { ok: false, error: 'googleapis package is not installed.', results: [] };
  }

  try {
    const credentials = JSON.parse(fs.readFileSync(credPath, 'utf8'));
    const token = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    const installed = credentials.installed || credentials.web;
    if (!installed) {
      return { ok: false, error: 'credentials.json must contain installed or web OAuth client settings.', results: [] };
    }
    const { client_secret, client_id, redirect_uris } = installed;
    const oAuth2Client = new google.auth.OAuth2(
      client_id,
      client_secret,
      redirect_uris?.[0] || 'http://localhost',
    );
    oAuth2Client.setCredentials(token);

    const gmail = google.gmail({ version: 'v1', auth: oAuth2Client });
    await gmail.users.getProfile({ userId: 'me' });

    return {
      ok: false,
      error:
        'Gmail is authorized but automated attachment download is not enabled in this build. Use manual uploads for daily CSV/XLSX files.',
      results: [
        { type: 'AP_DAILY', skipped: true },
        { type: 'AP_YTD', skipped: true },
        { type: 'NXN_YESTERDAY', skipped: true },
      ],
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Gmail API error: ${msg}`, results: [] };
  }
}

module.exports = { pullAllDailyReports };
