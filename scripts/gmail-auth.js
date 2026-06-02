/**
 * One-time OAuth: creates token.json for Gmail API (readonly).
 * Usage: npm run gmail-auth
 * Prerequisites: credentials.json from Google Cloud Console (OAuth desktop client).
 * Enable APIs: Gmail API, Google Drive API.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { google } = require('googleapis');

const ROOT = path.join(__dirname, '..');
/** Gmail + Drive (folder reports) — re-run npm run gmail-auth after changing scopes */
const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
];
const TOKEN_PATH = path.join(ROOT, 'token.json');
const CRED_PATH = path.join(ROOT, 'credentials.json');

function parseCodeFromArgvOrEnv() {
  const arg = process.argv.find((a) => a.startsWith('--code='));
  if (arg) return arg.slice('--code='.length).trim() || null;
  const e = process.env.GMAIL_AUTH_CODE;
  if (e && String(e).trim()) return String(e).trim();
  return null;
}

async function main() {
  if (!fs.existsSync(CRED_PATH)) {
    console.error('Missing credentials.json in project root. Create OAuth 2.0 Desktop credentials in Google Cloud Console and download JSON.');
    process.exit(1);
  }

  if (fs.existsSync(TOKEN_PATH)) {
    console.log('Note: token.json already exists — it will be overwritten with a new token after you authorize.\n');
    console.log('If you saw invalid_grant, delete token.json first or continue; this flow replaces it.\n');
  }

  const credentials = JSON.parse(fs.readFileSync(CRED_PATH, 'utf8'));
  const installed = credentials.installed || credentials.web;
  if (!installed) {
    console.error('credentials.json must have "installed" or "web" with client_id, client_secret, redirect_uris.');
    process.exit(1);
  }

  const { client_secret, client_id, redirect_uris } = installed;
  const redirect = redirect_uris?.[0] || 'http://localhost';
  const oAuth2Client = new google.auth.OAuth2(client_id, client_secret, redirect);

  const authUrl = oAuth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    /** Forces a refresh_token on re-auth (avoids blank refresh_token) and account picker. */
    prompt: 'consent select_account',
  });

  console.log('\nOpen this URL in your browser, sign in, approve access, then paste the redirect URL or code below.\n');
  console.log(authUrl);
  console.log('\n');

  let answer = parseCodeFromArgvOrEnv();
  if (!answer && !process.stdin.isTTY) {
    console.error(
      '\nThis session has no interactive keyboard (stdin is not a TTY), so the paste prompt cannot run here.\n\n' +
        'Do one of the following:\n' +
        `  • Open PowerShell or cmd, run:  cd /d "${ROOT}"  then  npm run gmail-auth\n` +
        '  • Or pass the code in one shot (PowerShell):\n' +
        '      $env:GMAIL_AUTH_CODE="paste-code-or-full-redirect-url-here"; npm run gmail-auth\n' +
        '    (cmd.exe):  set GMAIL_AUTH_CODE=paste-here && npm run gmail-auth\n' +
        '  • Or:  node scripts/gmail-auth.js --code=paste-code-or-full-url-here\n\n',
    );
    process.exit(1);
  }
  if (!answer) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    answer = await new Promise((resolve) => {
      rl.question('Paste the full redirect URL or the authorization code: ', resolve);
    });
    rl.close();
  } else {
    console.log('Using code from GMAIL_AUTH_CODE env or --code=... (non-interactive mode).\n');
  }

  let code = String(answer).trim();
  const m = code.match(/[?&]code=([^&]+)/);
  if (m) code = decodeURIComponent(m[1]);

  let tokens;
  try {
    const got = await oAuth2Client.getToken(code);
    tokens = got.tokens;
  } catch (err) {
    const msg = err && err.response && err.response.data ? JSON.stringify(err.response.data) : err.message;
    console.error('\nCould not exchange code for tokens:', msg);
    if (/invalid_grant/i.test(String(msg))) {
      console.error(
        '\ninvalid_grant usually means the code was already used, expired, or does not match this credentials.json. ' +
          'Run gmail-auth again, open a fresh browser URL, and paste the new redirect URL immediately.',
      );
    }
    process.exit(1);
  }
  oAuth2Client.setCredentials(tokens);
  if (!tokens.refresh_token) {
    console.warn(
      '\nWarning: Google did not return a refresh_token. Automated pulls may stop working after the access token expires. ' +
        'Revoke app access at https://myaccount.google.com/permissions , delete token.json, and run npm run gmail-auth again with prompt consent.',
    );
  }
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2));
  console.log('\nSaved token.json — Gmail and Drive folder pull use this token.\n');
  if (tokens.scope) {
    console.log('Granted OAuth scopes:');
    String(tokens.scope)
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((s) => console.log(' •', s));
    if (!String(tokens.scope).includes('drive.readonly')) {
      console.warn(
        '\nWarning: This token does not include drive.readonly. Enable Google Drive API in Cloud Console and ensure SCOPES in scripts/gmail-auth.js lists drive.readonly, then run this again.\n',
      );
    }
  } else {
    console.warn(
      '\nGoogle did not return a scope list on the token. If "Insufficient authentication scopes" appears on Drive pull, delete token.json and run npm run gmail-auth again (with Gmail + Drive APIs enabled).\n',
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
