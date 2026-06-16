/**
 * Google Drive folder → download CSV/XLSX (or export Google Sheets) → ingestReport.
 * Uses same credentials.json + token.json as Gmail (include Drive readonly scope — re-run npm run gmail-auth).
 *
 * Folders (env):
 *   DRIVE_REPORT_FOLDER_ID — pacing and other daily reports
 *   DRIVE_CPM_BUDGETS_FOLDER_ID — optional; CPM Campaign Budgets only (if different from reports folder)
 */
const path = require('path');
const AdmZip = require('adm-zip');
const { google } = require('googleapis');
const { ingestReport } = require('./ingest');
const { store } = require('./store');
const { getOAuth2Client, getTokenScopeStatus, DRIVE_INSUFFICIENT_SCOPE_MESSAGE } = require('./gmail');

const SHEET_EXPORT_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** MIME types we download directly */
const BINARY_MIMES = new Set([
  'text/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
]);

function extensionFromName(name) {
  const m = String(name || '').match(/(\.[a-z0-9]+)$/i);
  return m ? m[1].toLowerCase() : '';
}

function isZipFile(name, mimeType) {
  return (
    /\.zip$/i.test(String(name || '')) ||
    mimeType === 'application/zip' ||
    mimeType === 'application/x-zip-compressed'
  );
}

function looksLikeReportFile(name, mimeType) {
  if (isZipFile(name, mimeType)) return true;
  const ext = extensionFromName(name);
  if (/\.(csv|xlsx|xls)$/i.test(ext)) return true;
  if (mimeType === 'application/vnd.google-apps.spreadsheet') return true;
  if (mimeType && BINARY_MIMES.has(mimeType)) return true;
  if (mimeType && String(mimeType).includes('spreadsheet')) return true;
  return false;
}

/** @returns {boolean} */
function cpmBudgetsFilenameHint(filename) {
  const base = path.basename(String(filename || '').trim()).toLowerCase();
  if (!base) return false;
  return (
    /cpm[-_ ]?budget/i.test(base) ||
    /cpm campaign budget/i.test(base) ||
    (/campaign budget/i.test(base) && /cpm/i.test(base))
  );
}

/** @returns {boolean} */
function apBudgetsFilenameHint(filename) {
  const base = path.basename(String(filename || '').trim()).toLowerCase();
  if (!base) return false;
  return (
    /auction.?plus.*budget/i.test(base) ||
    (/auction.?plus/i.test(base) && /budget/i.test(base))
  );
}

/**
 * @returns {{ id: string, role: 'reports'|'cpm_budgets'|'ap_budgets' }[]}
 */
function getConfiguredDriveFolderIds() {
  const main = (process.env.DRIVE_REPORT_FOLDER_ID || '').trim();
  const ref  = (process.env.DRIVE_REFERENCE_FOLDER_ID || '').trim();
  const cpm  = (process.env.DRIVE_CPM_BUDGETS_FOLDER_ID || '').trim();
  const ap   = (process.env.DRIVE_AP_BUDGETS_FOLDER_ID || '').trim();
  /** @type {{ id: string, role: 'reports'|'cpm_budgets'|'ap_budgets' }[]} */
  const out = [];
  const seen = new Set();
  const add = (id, role) => { if (id && !seen.has(id)) { seen.add(id); out.push({ id, role }); } };
  add(main, 'reports');
  add(ref,  'reports');
  add(cpm,  'cpm_budgets');
  add(ap,   'ap_budgets');
  return out;
}

/**
 * @param {{ ok: boolean, reportType?: string }} ingest
 * @param {'reports'|'cpm_budgets'} role
 * @param {string} filename
 */
function shouldAcceptIngestForFolder(ingest, role, filename) {
  if (!ingest.ok) return false;
  if (role === 'cpm_budgets') {
    if (ingest.reportType === 'CPM_BUDGETS') return true;
    if (cpmBudgetsFilenameHint(filename)) return true;
    return false;
  }
  if (role === 'ap_budgets') {
    if (ingest.reportType === 'AP_BUDGETS') return true;
    if (apBudgetsFilenameHint(filename)) return true;
    return false;
  }
  return true;
}

async function downloadRawBuffer(drive /** @type any */, fileId) {
  const res = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'arraybuffer' });
  return Buffer.from(res.data);
}

/**
 * @param {import('googleapis').drive_v3.Drive} drive
 * @param {{ id: string, name: string, mimeType: string }} file
 */
async function downloadReportBuffer(drive, file) {
  const { id, name, mimeType } = file;
  if (mimeType === 'application/vnd.google-apps.spreadsheet') {
    const res = await drive.files.export(
      { fileId: id, mimeType: SHEET_EXPORT_XLSX },
      { responseType: 'arraybuffer' },
    );
    const base = String(name || 'spreadsheet').replace(/\.[^.]+$/, '');
    return { buffer: Buffer.from(res.data), filename: `${base}.xlsx` };
  }
  if (!looksLikeReportFile(name, mimeType)) {
    return null;
  }
  const res = await drive.files.get({ fileId: id, alt: 'media' }, { responseType: 'arraybuffer' });
  let filename = name || `drive-${id}`;
  if (!/\.(csv|xlsx|xls)$/i.test(filename) && mimeType === 'text/csv') {
    filename += '.csv';
  }
  return { buffer: Buffer.from(res.data), filename };
}

function persistDriveResult(payload, trigger) {
  const rec = {
    at: new Date().toISOString(),
    trigger,
    ok: payload.ok,
    message: payload.message,
    error: payload.error,
    results: payload.results,
    folderId: payload.folderId,
    folderIds: payload.folderIds,
  };
  store.lastDrivePull = rec;
  return {
    ok: rec.ok,
    message: rec.message,
    error: rec.error,
    results: rec.results,
    trigger: rec.trigger,
    at: rec.at,
    folderId: rec.folderId,
    folderIds: rec.folderIds,
  };
}

/**
 * Pull one Drive folder.
 * @param {import('googleapis').drive_v3.Drive} drive
 * @param {{ folderId: string, role: 'reports'|'cpm_budgets', skipUnchanged: boolean, force: boolean }} opts
 */
async function pullOneDriveFolder(drive, opts) {
  const { folderId, role, skipUnchanged, force } = opts;
  const results = [];
  let importCount = 0;

  /** @param {string} id @returns {Promise<string[]>} resolved folder IDs (handles shortcuts) */
  async function resolveFolderIds(id, mimeType, shortcutDetails) {
    if (mimeType === 'application/vnd.google-apps.folder') return [id];
    if (mimeType === 'application/vnd.google-apps.shortcut') {
      const targetMime = shortcutDetails && shortcutDetails.targetMimeType;
      const targetId   = shortcutDetails && shortcutDetails.targetId;
      if (targetMime === 'application/vnd.google-apps.folder' && targetId) return [targetId];
    }
    return [];
  }

  /** List files in a subfolder (one level deep, no recursion). */
  async function listSubfolder(subFolderId) {
    try {
      const res = await drive.files.list({
        q: `'${subFolderId}' in parents and trashed = false`,
        fields: 'files(id, name, mimeType, modifiedTime, shortcutDetails)',
        pageSize: 100,
        orderBy: 'modifiedTime desc',
      });
      return res.data.files || [];
    } catch { return []; }
  }

  let files;
  try {
    const listRes = await drive.files.list({
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'files(id, name, mimeType, modifiedTime, shortcutDetails)',
      pageSize: 100,
      orderBy: 'modifiedTime desc',
    });
    files = listRes.data.files || [];
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const code = e && e.code;
    if (code === 403 || /insufficient authentication scopes/i.test(msg)) {
      return { ok: false, error: DRIVE_INSUFFICIENT_SCOPE_MESSAGE, results: [], importCount: 0, folderId };
    }
    let hint = msg;
    if (code === 404 || /not found/i.test(msg)) {
      hint += ` Check folder ${folderId} and that this Google account can open it in drive.google.com.`;
    }
    return { ok: false, error: hint, results: [], importCount: 0, folderId };
  }

  // Expand top-level folders and shortcuts into a flat file list
  const flatFiles = [];
  for (const file of files) {
    const subIds = await resolveFolderIds(file.id, file.mimeType || '', file.shortcutDetails);
    if (subIds.length) {
      for (const subId of subIds) {
        const subFiles = await listSubfolder(subId);
        for (const sf of subFiles) {
          flatFiles.push({ ...sf, _parentName: file.name });
        }
      }
    } else {
      flatFiles.push(file);
    }
  }

  for (const file of flatFiles) {
    const id = file.id;
    const name = file._parentName ? `${file._parentName}/${file.name || ''}` : (file.name || '');
    const mimeType = file.mimeType || '';
    const modifiedTime = file.modifiedTime || '';
    const folderTag = role === 'cpm_budgets' ? ' [CPM Budgets folder]' : role === 'ap_budgets' ? ' [AP Budgets folder]' : '';

    if (!looksLikeReportFile(file.name || '', mimeType)) {
      results.push({
        ok: true,
        skipped: true,
        fileId: id,
        name: name + folderTag,
        mimeType,
        folderId,
        folderRole: role,
        reason: 'Not a supported file type (.csv, .xlsx, .xls, .zip, or Google Sheet).',
      });
      continue;
    }

    if (!force && skipUnchanged && store.driveFileVersions[id] === modifiedTime) {
      results.push({
        ok: true,
        skipped: true,
        fileId: id,
        name: name + folderTag,
        modifiedTime,
        folderId,
        folderRole: role,
        reason: 'Unchanged since last ingest (set DRIVE_SKIP_UNCHANGED=0 or pass force to re-import).',
      });
      continue;
    }

    try {
      if (isZipFile(name, mimeType)) {
        const zbuf = await downloadRawBuffer(drive, id);
        const zip = new AdmZip(zbuf);
        const entries = zip
          .getEntries()
          .filter((e) => !e.isDirectory && /\.(csv|xlsx|xls)$/i.test(e.entryName));
        if (!entries.length) {
          results.push({
            ok: false,
            fileId: id,
            name: name + folderTag,
            folderId,
            folderRole: role,
            error: 'ZIP contains no .csv / .xlsx / .xls files at the archive root or in subpaths.',
          });
          continue;
        }
        let zipImported = 0;
        for (const ent of entries) {
          const innerName = path.basename(String(ent.entryName).replace(/\\/g, '/'));
          const innerBuf = ent.getData();
          const ingest = ingestReport(innerBuf, innerName);
          if (!shouldAcceptIngestForFolder(ingest, role, innerName)) {
            if (ingest.ok && (role === 'cpm_budgets' || role === 'ap_budgets')) {
              const label = role === 'ap_budgets' ? 'AuctionPlus Campaign Budgets' : 'CPM Campaign Budgets';
              results.push({
                ok: true,
                skipped: true,
                fileId: id,
                name: `${name} → ${innerName}${folderTag}`,
                folderId,
                folderRole: role,
                reason: `Not ${label} (detected ${ingest.reportType || 'unknown'}).`,
              });
            } else if (!ingest.ok) {
              results.push({
                ok: false,
                fileId: id,
                name: `${name} → ${innerName}${folderTag}`,
                folderId,
                folderRole: role,
                error: ingest.error || 'Ingest failed',
              });
            }
            continue;
          }
          zipImported += 1;
          importCount += 1;
          results.push({
            ok: true,
            fileId: id,
            name: `${name} → ${innerName}${folderTag}`,
            rowCount: ingest.rowCount,
            reportType: ingest.reportType,
            modifiedTime,
            folderId,
            folderRole: role,
          });
        }
        if (zipImported > 0) store.driveFileVersions[id] = modifiedTime;
        continue;
      }

      const got = await downloadReportBuffer(drive, { id, name, mimeType });
      if (!got) {
        results.push({
          ok: false,
          fileId: id,
          name: name + folderTag,
          folderId,
          folderRole: role,
          error: 'Could not download or export this file type.',
        });
        continue;
      }
      const ingest = ingestReport(got.buffer, got.filename);
      if (!shouldAcceptIngestForFolder(ingest, role, got.filename)) {
        if (ingest.ok && (role === 'cpm_budgets' || role === 'ap_budgets')) {
          const label = role === 'ap_budgets' ? 'AuctionPlus Campaign Budgets' : 'CPM Campaign Budgets';
          results.push({
            ok: true,
            skipped: true,
            fileId: id,
            name: got.filename + folderTag,
            folderId,
            folderRole: role,
            reason: `Not ${label} (detected ${ingest.reportType || 'unknown'}).`,
          });
        } else {
          results.push({
            ok: false,
            fileId: id,
            name: got.filename + folderTag,
            folderId,
            folderRole: role,
            error: ingest.error || 'Ingest failed',
          });
        }
        continue;
      }
      store.driveFileVersions[id] = modifiedTime;
      importCount += 1;
      results.push({
        ok: true,
        fileId: id,
        name: got.filename + folderTag,
        rowCount: ingest.rowCount,
        reportType: ingest.reportType,
        modifiedTime,
        folderId,
        folderRole: role,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ ok: false, fileId: id, name: name + folderTag, folderId, folderRole: role, error: msg });
    }
  }

  return { ok: importCount > 0, results, importCount, folderId };
}

/**
 * @param {{ folderId?: string, trigger?: 'api'|'cron'|'startup', force?: boolean }} [options]
 */
async function pullReportsFromDriveFolder(options = {}) {
  const trigger =
    options.trigger === 'cron' ? 'cron' : options.trigger === 'startup' ? 'startup' : 'api';
  const skipUnchanged = process.env.DRIVE_SKIP_UNCHANGED !== '0';
  const force = options.force === true;

  const explicitFolder = options.folderId != null && String(options.folderId).trim() !== '';
  const folders = explicitFolder
    ? [{ id: String(options.folderId).trim(), role: 'reports' }]
    : getConfiguredDriveFolderIds();

  if (!folders.length) {
    return persistDriveResult(
      {
        ok: false,
        error:
          'No Drive folder set. Add DRIVE_REPORT_FOLDER_ID and/or DRIVE_CPM_BUDGETS_FOLDER_ID (Google Drive folder IDs from the URL), then restart the server.',
        results: [],
        message: 'Drive folder not configured.',
        folderId: null,
        folderIds: [],
      },
      trigger,
    );
  }

  const auth = getOAuth2Client();
  if (!auth) {
    return persistDriveResult(
      {
        ok: false,
        error: 'Google not configured. Add credentials.json and run npm run gmail-auth (includes Gmail + Drive scopes).',
        results: [],
        message: 'Not configured.',
        folderId: folders.map((f) => f.id).join(','),
        folderIds: folders.map((f) => f.id),
      },
      trigger,
    );
  }

  const scopeStatus = getTokenScopeStatus();
  if (scopeStatus.hasDriveReadonly === false) {
    return persistDriveResult(
      {
        ok: false,
        error: DRIVE_INSUFFICIENT_SCOPE_MESSAGE,
        results: [],
        message: 'Drive scope missing on token.',
        folderId: folders.map((f) => f.id).join(','),
        folderIds: folders.map((f) => f.id),
      },
      trigger,
    );
  }

  const drive = google.drive({ version: 'v3', auth });
  const allResults = [];
  let importCount = 0;
  const folderIds = [];

  for (const { id, role } of folders) {
    folderIds.push(id);
    const one = await pullOneDriveFolder(drive, { folderId: id, role, skipUnchanged, force });
    if (one.error && !one.results.length) {
      allResults.push({
        ok: false,
        folderId: id,
        folderRole: role,
        error: one.error,
        name: `(folder ${id.slice(0, 8)}…)`,
      });
      continue;
    }
    allResults.push(...one.results);
    importCount += one.importCount;
  }

  const ok = importCount > 0;
  const cpmImported = allResults.some((r) => r.reportType === 'CPM_BUDGETS' && r.ok && !r.skipped);
  const apImported  = allResults.some((r) => r.reportType === 'AP_BUDGETS'  && r.ok && !r.skipped);
  let message = ok
    ? `Imported ${importCount} report(s) from ${folders.length} Drive folder(s).`
    : 'No new or changed reports were imported from Drive.';
  if (ok && cpmImported) message += ' Includes CPM Campaign Budgets.';
  if (ok && apImported)  message += ' Includes AuctionPlus Campaign Budgets.';

  return persistDriveResult(
    {
      ok,
      message,
      error: ok ? undefined : allResults.find((r) => r.error)?.error || message,
      results: allResults,
      folderId: folderIds.join(','),
      folderIds,
    },
    trigger,
  );
}

module.exports = {
  pullReportsFromDriveFolder,
  getConfiguredDriveFolderIds,
  cpmBudgetsFilenameHint,
  apBudgetsFilenameHint,
};
