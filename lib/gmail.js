/**
 * Gmail automation — search, download attachments, ingest (PLAN.md §9).
 * Requires credentials.json + token.json in project root (run: npm run gmail-auth).
 */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { google } = require('googleapis');
const { ingestReport } = require('./ingest');
const { store } = require('./store');

const ROOT = path.join(__dirname, '..');

/** Must match SCOPES in scripts/gmail-auth.js */
const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

/** Single message for Drive 403 / insufficient scopes (token created before Drive was added, etc.) */
const DRIVE_INSUFFICIENT_SCOPE_MESSAGE =
  'Request had insufficient authentication scopes. If you added Drive after Gmail auth, re-run npm run gmail-auth and enable the Google Drive API for this Cloud project. Also confirm token.json was created after scopes included drive.readonly (re-authorize).';

/** Best-effort parse of googleapis / OAuth errors */
function oauthErrorDetail(err) {
  const d = err && err.response && err.response.data;
  if (d && typeof d === 'object') {
    const desc = d.error_description;
    if (typeof desc === 'string' && desc.trim()) return desc.trim();
    const e = d.error;
    if (typeof e === 'string' && e.trim()) return e.trim();
    if (e && typeof e === 'object' && typeof e.message === 'string') return e.message.trim();
  }
  if (typeof d === 'string' && d.trim()) {
    try {
      const parsed = JSON.parse(d);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.error_description === 'string') return parsed.error_description.trim();
        if (typeof parsed.error === 'string') return parsed.error.trim();
      }
    } catch (_) {
      return d.trim();
    }
  }
  const errs = err && err.errors;
  if (Array.isArray(errs) && errs[0] && typeof errs[0].message === 'string') return errs[0].message.trim();
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

function formatGmailAuthFailure(err) {
  const raw = oauthErrorDetail(err);
  const isInvalidGrant = /invalid_grant/i.test(raw);
  if (isInvalidGrant) {
    return {
      error:
        'Gmail OAuth invalid_grant — refresh token is no longer valid. Delete token.json in the project root, then run npm run gmail-auth and sign in again. ' +
        'If this OAuth app is in Google Cloud "Testing", tokens may expire after ~7 days unless the app is published or your Google account stays listed under Test users. ' +
        'If you regenerated the client secret, download a new credentials.json.',
      message: 'Re-authorize Gmail (invalid_grant).',
    };
  }
  return {
    error: `Gmail auth failed: ${raw}. If this persists, delete token.json and run npm run gmail-auth again.`,
    message: 'Gmail auth failed.',
  };
}

const SEARCH_QUERIES = {
  // Do not add bare "Auction Plus" — it matches AP Campaigns YTD emails and causes double YTD ingest.
  // Exclude YTD subjects; "-" in quoted phrases is fine; bare -word is Gmail NOT.
  AP_DAILY:
    process.env.GMAIL_QUERY_AP_DAILY ||
    'has:attachment (filename:csv OR filename:xlsx) ("Auction Plus - Report Daily" OR "Report Daily") -"Campaigns YTD" -"AP Campaigns YTD"',
  AP_YTD: process.env.GMAIL_QUERY_AP_YTD || 'has:attachment ("AP Campaigns YTD" OR "Campaigns YTD")',
  NXN_YESTERDAY:
    process.env.GMAIL_QUERY_NXN_YEST || 'has:attachment ("Yesterday Spend" OR "Spend Monitoring")',
  /** Nexxen often uses subject "Report succeeded: …" and .zip / .xls; phrase matches subject or attachment name */
  DSP_LOOKUP:
    process.env.GMAIL_QUERY_DSP_LOOKUP ||
    'has:attachment "DSP Campaign ID and Name Lookup"',
};

function parseScopesFromTokenObject(token) {
  const raw = token && typeof token.scope === 'string' ? token.scope.trim() : '';
  if (!raw) return [];
  return raw.split(/\s+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Scopes Google stored on the last token exchange (see token.json `scope`).
 * If `scope` is missing, both `hasGmailReadonly` and `hasDriveReadonly` are null — re-auth still fixes issues.
 * @returns {{ scopes: string[], hasGmailReadonly: boolean | null, hasDriveReadonly: boolean | null }}
 */
function getTokenScopeStatus() {
  const tokenPath = path.join(ROOT, 'token.json');
  const empty = { scopes: [], hasGmailReadonly: null, hasDriveReadonly: null };
  if (!fs.existsSync(tokenPath)) return empty;
  try {
    const token = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    const scopes = parseScopesFromTokenObject(token);
    if (!scopes.length) return empty;
    return {
      scopes,
      hasGmailReadonly: scopes.includes(GMAIL_READONLY_SCOPE),
      hasDriveReadonly: scopes.includes(DRIVE_READONLY_SCOPE),
    };
  } catch {
    return empty;
  }
}

function getOAuth2Client() {
  const credPath = path.join(ROOT, 'credentials.json');
  const tokenPath = path.join(ROOT, 'token.json');
  if (!fs.existsSync(credPath) || !fs.existsSync(tokenPath)) return null;
  const credentials = JSON.parse(fs.readFileSync(credPath, 'utf8'));
  const token = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
  const installed = credentials.installed || credentials.web;
  if (!installed) return null;
  const { client_secret, client_id, redirect_uris } = installed;
  const oAuth2Client = new google.auth.OAuth2(
    client_id,
    client_secret,
    redirect_uris?.[0] || 'http://localhost',
  );
  oAuth2Client.setCredentials(token);
  return oAuth2Client;
}

/** @param {import('googleapis').gmail_v1.Schema$MessagePart} part */
function walkParts(part, fn) {
  if (!part) return;
  fn(part);
  if (part.parts) part.parts.forEach((p) => walkParts(p, fn));
}

const ATTACH_EXT = /\.(csv|xlsx|xls|zip)$/i;

function partLooksLikeReport(part) {
  const name = (part.filename || '').trim();
  if (name && ATTACH_EXT.test(name)) return true;
  const mt = (part.mimeType || '').toLowerCase();
  if (mt === 'application/zip' || mt === 'application/x-zip-compressed') return true;
  return mt === 'text/csv' || mt === 'application/vnd.ms-excel' || mt.includes('spreadsheet');
}

/**
 * Nexxen Report Center often delivers a .zip; Drive path uses the same pattern.
 * @returns {{ buffer: Buffer, filename: string } | { error: string }}
 */
function maybeUnzipReportBuffer(buffer, filename) {
  const ext = path.extname(filename).toLowerCase();
  if (ext !== '.zip') return { buffer, filename };
  try {
    const zip = new AdmZip(buffer);
    const entries = zip
      .getEntries()
      .filter((e) => !e.isDirectory && /\.(csv|xlsx|xls)$/i.test(e.entryName));
    if (!entries.length) {
      return { error: `ZIP "${filename}" has no .csv, .xlsx, or .xls inside.` };
    }
    const score = (entryName) => {
      const n = String(entryName).toLowerCase();
      let s = 0;
      if (/dsp|lookup/.test(n)) s += 3;
      if (/campaign|nexxen|report/.test(n)) s += 1;
      return s;
    };
    entries.sort((a, b) => score(b.entryName) - score(a.entryName));
    const ent = entries[0];
    const innerName = path.basename(String(ent.entryName).replace(/\\/g, '/'));
    return { buffer: ent.getData(), filename: innerName };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { error: `Could not read ZIP "${filename}": ${msg}` };
  }
}

/**
 * @param {import('googleapis').gmail_v1.Gmail} gmail
 * @param {string} query
 */
async function getLatestReportAttachment(gmail, query) {
  const list = await gmail.users.messages.list({
    userId: 'me',
    q: query,
    maxResults: 8,
  });
  const messages = list.data.messages || [];
  if (!messages.length) {
    return { error: 'No messages matched this search. Adjust GMAIL_QUERY_* env vars or email subjects.' };
  }

  for (const m of messages) {
    const full = await gmail.users.messages.get({
      userId: 'me',
      id: m.id,
      format: 'full',
    });
    const payload = full.data.payload;
    if (!payload) continue;

    const candidates = [];
    walkParts(payload, (part) => {
      if (part.body?.attachmentId && partLooksLikeReport(part)) {
        candidates.push(part);
      }
    });

    for (const part of candidates) {
      const att = await gmail.users.messages.attachments.get({
        userId: 'me',
        messageId: m.id,
        id: part.body.attachmentId,
      });
      const raw = att.data.data;
      if (!raw) continue;
      const buffer = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
      const filename =
        part.filename && part.filename.trim()
          ? part.filename.trim()
          : `message-${m.id}.csv`;
      const unzipped = maybeUnzipReportBuffer(buffer, filename);
      if (unzipped.error) continue;
      return { buffer: unzipped.buffer, filename: unzipped.filename, messageId: m.id };
    }
  }

  return { error: 'No CSV/XLSX/XLS/ZIP report attachment found in recent matching messages.' };
}

/**
 * @param {{ trigger?: 'api' | 'cron' | 'startup' }} [options]
 * @returns {Promise<{ ok: boolean, error?: string, message?: string, results: Array<Record<string, unknown>>, trigger: string, at?: string }>}
 */
async function pullAllDailyReports(options = {}) {
  const trigger =
    options.trigger === 'cron' ? 'cron' : options.trigger === 'startup' ? 'startup' : 'api';

  function persistAndReturn(payload) {
    const rec = {
      at: new Date().toISOString(),
      trigger,
      ok: payload.ok,
      message: payload.message,
      error: payload.error,
      results: payload.results,
    };
    store.lastGmailPull = rec;
    return {
      ok: rec.ok,
      message: rec.message,
      error: rec.error,
      results: rec.results,
      trigger: rec.trigger,
      at: rec.at,
    };
  }

  const auth = getOAuth2Client();
  if (!auth) {
    return persistAndReturn({
      ok: false,
      error:
        'Gmail not configured. Add credentials.json and run npm run gmail-auth once to create token.json.',
      results: [],
      message: 'Gmail not configured.',
    });
  }

  const gmail = google.gmail({ version: 'v1', auth });

  try {
    await gmail.users.getProfile({ userId: 'me' });
  } catch (e) {
    let { error, message } = formatGmailAuthFailure(e);
    try {
      const t = JSON.parse(fs.readFileSync(path.join(ROOT, 'token.json'), 'utf8'));
      if (!t.refresh_token) {
        error +=
          ' token.json has no refresh_token — delete it, revoke this app at https://myaccount.google.com/permissions if needed, then run npm run gmail-auth again.';
      }
    } catch (_) {}
    return persistAndReturn({
      ok: false,
      error,
      results: [],
      message,
    });
  }

  const results = [];
  /** Same email can match multiple search queries (e.g. broad AP_DAILY + AP_YTD); ingest once per message. */
  const ingestedMessageIds = new Set();

  for (const [type, query] of Object.entries(SEARCH_QUERIES)) {
    try {
      const got = await getLatestReportAttachment(gmail, query);
      if (got.error) {
        results.push({ type, ok: false, error: got.error });
        continue;
      }
      if (ingestedMessageIds.has(got.messageId)) {
        results.push({
          type,
          ok: true,
          skipped: true,
          messageId: got.messageId,
          filename: got.filename,
          message: 'Skipped — this Gmail message was already imported in this pull.',
        });
        continue;
      }
      const ingest = ingestReport(got.buffer, got.filename);
      if (!ingest.ok) {
        results.push({
          type,
          ok: false,
          filename: got.filename,
          error: ingest.error || 'Ingest failed',
        });
        continue;
      }
      ingestedMessageIds.add(got.messageId);
      results.push({
        type,
        ok: true,
        filename: got.filename,
        rowCount: ingest.rowCount,
        reportType: ingest.reportType,
        messageId: got.messageId,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ type, ok: false, error: msg });
    }
  }

  const importCount = results.filter((r) => r.ok && !r.skipped).length;
  const ok = importCount > 0;
  const message = ok
    ? `Imported ${importCount} report(s) from Gmail.`
    : 'No reports were imported. Check Gmail search queries and attachments.';

  const firstErr = results.find((r) => r.error)?.error;
  return persistAndReturn({
    ok,
    message,
    error: ok ? undefined : firstErr || message,
    results,
  });
}

module.exports = {
  pullAllDailyReports,
  getOAuth2Client,
  SEARCH_QUERIES,
  getTokenScopeStatus,
  DRIVE_INSUFFICIENT_SCOPE_MESSAGE,
};
