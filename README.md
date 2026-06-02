# Campaign Pacing Dashboard

Node.js **Express** app that replaces the Google Sheet workflow for **campaign pacing**, **ROAS**, and **report uploads**. Data lives in an **in-memory store** (resets on restart). Run locally on **http://localhost:3000** by default.

## Quick start

```bash
npm install
npm start
```

Open **http://localhost:3000**. Use the tabs: **Summary**, **Campaign Table**, **AuctionPlus**, **Upload Status**.

**Troubleshooting:** If the UI shows *Expected JSON but received HTML* (often a 404 page), something else may be bound to port **3000** or an **old** `node server.js` is still running without the current API routes. Stop other servers on that port, then run **`npm start`** again and reload. Quick check: `http://localhost:3000/api/summary` should return JSON, not an HTML 404.

## Data flow (overview)

1. **Bi-weekly** (overwrite): MASTER CAMPAIGN ID JOIN LOOKUP, CPM/AP Campaign Budgets. **DSP CAMPAIGN ID AND NAME LOOKUPS** is **generated automatically** from MASTER + AP Campaigns YTD (unique `insertion_order_id` / names); you can still upload a separate DSP file if needed. Flight dates come from **Pacing**, **MASTER**, and **CPM/AP Budgets** — not a separate Campaign Start/End file.
2. **Daily** (append / upsert): Pacing Report, Advertiser Performance Report, AP Campaigns YTD.
3. **Daily** (overwrite): Auction Plus Report Daily, Yesterday Spend Monitoring.

Files are **CSV or Excel** (`.csv`, `.xlsx`, `.xls`). The server **auto-detects** the report from column headers. Row 1 may be a metadata line starting with `Data range:` (skipped automatically).

**Legacy:** you can still upload a **JSON** file shaped like `/api/campaign-performance` to override the old demo payload.

## API

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/campaigns` | Computed campaigns (query: `status=all`, `type=cpm\|auctionplus`) |
| `GET` | `/api/campaign/:nxnId` | One campaign by NXN (DSP insertion order) ID |
| `GET` | `/api/summary` | Aggregate counts, by assignee, pacing distribution |
| `GET` | `/api/upload-status` | `uploadLog` + `biweeklyUploadedAt` |
| `POST` | `/api/upload` | Multipart field `file` — tabular reports or legacy JSON |
| `GET` | `/api/gmail-status` | Whether Gmail files exist, last pull, auto-pull interval, search queries |
| `POST` | `/api/gmail-pull` | Download latest matching attachments and ingest (requires OAuth; see below) |
| `GET` | `/api/health` | Health + `storeStatus` row counts |
| `GET` | `/api/campaign-performance` | Legacy JSON demo / uploaded override |

## Gmail automation (optional)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project, enable **Gmail API**, and create **OAuth 2.0 Client ID** (Desktop app). Download JSON and save it as **`credentials.json`** in the project root (same folder as `package.json`). Use **`credentials.example.json`** only as a shape reference — your real file comes from Google’s download.
2. Run **`npm run gmail-auth`**, open the printed URL, sign in, then paste the redirect URL or code when prompted. This creates **`token.json`** (gitignored).
3. Restart **`npm start`**. On each startup the server **automatically pulls Gmail and Drive reports** (when OAuth and folder env are set). It also runs a **daily automated Gmail pull at 7:00 AM Pacific** and a **Drive folder pull** (default 9:30 AM). Use the dashboard buttons for manual runs anytime.

**Search queries** (override with env): `GMAIL_QUERY_AP_DAILY`, `GMAIL_QUERY_AP_YTD`, `GMAIL_QUERY_NXN_YEST`. The default AP Daily query targets **`Auction Plus - Report Daily`** / **`Report Daily`** and excludes **`Campaigns YTD`** so it does not match AP Campaigns YTD threads. Gmail pull also **deduplicates by message ID** so overlapping searches never ingest the same email twice in one run.

## Configuration

- **Port:** `PORT` environment variable (default `3000`).
- **`GMAIL_DISABLE_AUTO_PULL`:** set to `1` to turn off the daily scheduled pull and the startup Gmail pull.
- **`DISABLE_STARTUP_PULL`:** set to `1` to skip both Gmail and Drive pulls on server restart (scheduled cron pulls still run unless disabled separately).
- **`GMAIL_DAILY_CRON`:** optional cron expression (default `0 7 * * *` = 7:00 every day — interpreted in the timezone below).
- **`GMAIL_DAILY_TIMEZONE`:** optional IANA zone (default **`America/Los_Angeles`** for 7:00 AM Pacific).
- **`GMAIL_QUERY_*`:** optional Gmail search strings per report type.
- **`DRIVE_REPORT_FOLDER_ID`:** folder ID from Google Drive URL — Pacing and other CSV/XLSX reports.
- **`DRIVE_CPM_BUDGETS_FOLDER_ID`:** optional second folder for **CPM Campaign Budgets** only (if not in the reports folder). Same scheduled cron pulls both folders.
- **`DRIVE_DAILY_CRON`:** optional (default `30 9 * * *` = **9:30 AM** daily in `DRIVE_DAILY_TIMEZONE`).
- **`DRIVE_DAILY_TIMEZONE`:** optional (default **`America/Los_Angeles`**).
- **`DRIVE_DISABLE_AUTO_PULL`:** set to `1` to turn off the scheduled Drive pull and the startup Drive pull.
- **`DRIVE_SKIP_UNCHANGED`:** set to `0` to re-import files even when Drive `modifiedTime` is unchanged.

## Requirements

- Node.js 18+

## Project layout

```
.
├── server.js
├── lib/
│   ├── store.js          # In-memory store
│   ├── parseFile.js      # CSV / XLSX parsing
│   ├── reports.js        # Report detection + field cleaning
│   ├── ingest.js         # Upload routing into store
│   ├── masterJoin.js     # MASTER table ID resolution
│   ├── campaigns.js      # ROAS, pacing, API shapes
│   └── gmail.js          # Gmail pull (optional)
├── public/
│   ├── index.html
│   └── 404.html
├── scripts/
│   └── gmail-auth.js     # One-time OAuth (npm run gmail-auth)
├── PLAN.md               # Implementation spec
└── README.md
```

## Notes

- **SPEND** in performance reports may include `$` and commas; the server stores **`SPEND_CLEAN`**.
- Campaigns missing from MASTER still appear with `campaignType: "unknown"` and `nxnId: null` where applicable.
- **No auth / HTTPS / database** in this local setup; the structure is meant to allow SQLite or Postgres later.

## For reviewers (clone & run)

```bash
git clone <repo-url>
cd campaign-pacing-dashboard   # or your clone folder name
npm install
cp .env.example .env           # optional; edit Drive folder IDs if using Drive pull
npm start
```

Open **http://localhost:3000**. Reference budget files in `data/` load automatically. Gmail/Drive pulls need your own `credentials.json` and `npm run gmail-auth` — see **Gmail automation** above. Never commit `.env`, `credentials.json`, or `token.json`.
