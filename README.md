# Campaign Pacing Dashboard

A local web app that gives the MediaJel team a single place to monitor digital advertising campaign performance — pacing, ROAS, and spend — across Nexxen (NXN) and the Dashboard platform.

---

## What It Does

Every day, campaign managers need to answer a few core questions:

- Are our campaigns delivering impressions on pace with their budgets?
- How much are we spending vs. what we planned?
- Is our Return on Ad Spend (ROAS) where it needs to be?

This app consolidates data from multiple sources (email reports, Google Drive, manual file uploads) and presents it in a clean, color-coded dashboard — replacing a fragile multi-tab Google Sheet workflow.

**What you'll see:**

| Feature | Description |
|---|---|
| Campaign Table | All live campaigns with pacing %, status (green/yellow/red), ROAS, impressions, and spend |
| Summary View | Aggregate counts, pacing distribution, and assignee breakdown |
| Campaign Detail | Drill into any campaign for a full performance breakdown |
| Budget Management | View and edit campaign budgets, impression targets, and flight dates |
| Upload Status | See when the last data pull or manual upload happened |

---

## Getting Started (No Engineering Experience Required)

### What You Need

- A computer running **macOS or Windows**
- **Node.js 18 or later** — [Download here](https://nodejs.org/en/download) (choose the "LTS" version)
- **Git** — [Download here](https://git-scm.com/downloads) if you don't have it
- A terminal (search "Terminal" on Mac, "PowerShell" on Windows)

### Step 1 — Get the Code

Open your terminal and run:

```bash
git clone https://github.com/MediaJel/campaign-pacing-dashboard.git
cd campaign-pacing-dashboard
```

### Step 2 — Install Dependencies

```bash
npm install
```

This downloads the libraries the app needs. Takes about a minute.

### Step 3 — Start the App

```bash
npm start
```

You should see output like:

```
Server running at http://localhost:3000
```

### Step 4 — Open the Dashboard

Open your browser and go to: **http://localhost:3000**

That's it. The app is running locally on your machine.

---

## Loading Data

The app starts with an empty store. To see real campaign data:

### Option A — Upload Files Manually

1. Go to the **Upload** tab in the dashboard sidebar
2. Drag and drop (or browse for) a CSV or Excel file
3. The app auto-detects the report type by its column headers

Supported files:
- Pacing Reports (CSV/XLSX)
- Advertiser Performance Reports (CSV/XLSX)
- MASTER Campaign Lookup (CSV/XLSX)
- CPM and AuctionPlus Budget files (CSV/XLSX)
- DSP Campaign ID/Name Lookups (CSV/XLSX)

### Option B — Connect Gmail & Google Drive (Automated)

If you have access to the MediaJel Google Workspace, the app can pull reports automatically from Gmail attachments and a shared Google Drive folder. This requires a one-time OAuth setup — see the **Gmail automation** section below or ask an engineer to walk you through `npm run gmail-auth`.

Once configured, the app will:
- Pull Gmail reports every morning at **7:00 AM Pacific**
- Pull Google Drive reports every morning at **9:30 AM Pacific**
- Automatically pull both on server startup

---

## Understanding the Dashboard

### Pacing Status Colors

| Color | Meaning | Pacing Range |
|---|---|---|
| Green | On Pace | 95% – 105% of expected delivery |
| Yellow | Slightly off | 85% – 95% or 105% – 115% |
| Red | Significantly off | Below 85% or above 115% |

### Key Metrics

- **Pacing %** — Actual impressions delivered vs. what was expected at this point in the campaign flight
- **ROAS** — Revenue divided by spend (higher is better)
- **Yesterday's Spend** — Compares Dashboard spend vs. Nexxen spend to catch discrepancies
- **Flight Dates** — The start and end dates of a campaign's booked run

---

## Stopping the App

In the terminal where the app is running, press `Ctrl + C`.

> **Note:** All data loaded during a session is held in memory and clears when the app stops. To persist data across restarts, contact an engineer about enabling the JSON cache files in the `data/` folder.

---

## Troubleshooting

**The page loads but shows no campaigns.**
No data has been loaded yet. Upload a Pacing Report or Performance Report CSV.

**"Expected JSON but received HTML" error in the UI.**
Another process is likely bound to port 3000, or an old `node server.js` is still running. Stop it, then run `npm start` again. Quick check: `http://localhost:3000/api/summary` should return JSON, not an HTML 404.

**"Port 3000 already in use."**
Create a `.env` file in the project folder containing `PORT=3001`, then restart the app.

**Can multiple people use this at the same time?**
The app runs on your local machine and is only accessible to you. It is not a shared cloud service.

**How do I get the latest version?**
In the project folder, run `git pull` then `npm install`.

---

## Technical Reference

### Data Flow

1. **Bi-weekly** (overwrite): MASTER CAMPAIGN ID JOIN LOOKUP, CPM/AP Campaign Budgets. The DSP CAMPAIGN ID AND NAME LOOKUP is auto-generated from MASTER + AP Campaigns YTD; you can upload a separate DSP file if needed. Flight dates come from Pacing, MASTER, and CPM/AP Budgets.
2. **Daily** (append / upsert): Pacing Report, Advertiser Performance Report, AP Campaigns YTD.
3. **Daily** (overwrite): Auction Plus Report Daily, Yesterday Spend Monitoring.

Files are CSV or Excel (`.csv`, `.xlsx`, `.xls`). The server auto-detects the report type from column headers. Row 1 may be a metadata line starting with `Data range:` — this is skipped automatically.

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/campaigns` | Computed campaigns (query: `status=all`, `type=cpm\|auctionplus`) |
| `GET` | `/api/campaign/:nxnId` | One campaign by NXN insertion order ID |
| `GET` | `/api/summary` | Aggregate counts, by assignee, pacing distribution |
| `GET` | `/api/upload-status` | `uploadLog` + `biweeklyUploadedAt` |
| `POST` | `/api/upload` | Multipart field `file` — tabular reports or legacy JSON |
| `GET` | `/api/gmail-status` | Gmail OAuth status, last pull, schedule, search queries |
| `POST` | `/api/gmail-pull` | Trigger a manual Gmail pull (requires OAuth) |
| `GET` | `/api/health` | Server health + store row counts |

### Gmail Automation (Optional)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project, enable **Gmail API** and **Google Drive API**, and create an **OAuth 2.0 Client ID** (Desktop app). Download the JSON and save it as **`credentials.json`** in the project root. Use `credentials.example.json` only as a shape reference.
2. Run `npm run gmail-auth`, open the printed URL, sign in, then paste the redirect URL or code when prompted. This creates `token.json` (gitignored).
3. Restart `npm start`. The server will automatically pull Gmail and Drive reports on startup and on the daily schedule.

Search queries can be overridden with env vars: `GMAIL_QUERY_AP_DAILY`, `GMAIL_QUERY_AP_YTD`, `GMAIL_QUERY_NXN_YEST`. Gmail pull deduplicates by message ID so overlapping searches never ingest the same email twice.

### Configuration

Copy `.env.example` to `.env` to override defaults:

| Variable | Default | What It Does |
|---|---|---|
| `PORT` | `3000` | Port the server runs on |
| `DRIVE_REPORT_FOLDER_ID` | — | Google Drive folder ID for daily reports |
| `DRIVE_CPM_BUDGETS_FOLDER_ID` | — | Optional second folder for CPM budgets |
| `GMAIL_DAILY_CRON` | `0 7 * * *` | When to pull Gmail (7:00 AM daily) |
| `GMAIL_DAILY_TIMEZONE` | `America/Los_Angeles` | Timezone for Gmail cron |
| `DRIVE_DAILY_CRON` | `30 9 * * *` | When to pull Drive (9:30 AM daily) |
| `DRIVE_DAILY_TIMEZONE` | `America/Los_Angeles` | Timezone for Drive cron |
| `GMAIL_DISABLE_AUTO_PULL` | — | Set to `1` to disable Gmail automation |
| `DRIVE_DISABLE_AUTO_PULL` | — | Set to `1` to disable Drive automation |
| `DISABLE_STARTUP_PULL` | — | Set to `1` to skip pulls on server start |
| `DRIVE_SKIP_UNCHANGED` | `1` | Set to `0` to re-import unchanged Drive files |

### Requirements

- Node.js 18+

### Project Layout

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
│   ├── drive.js          # Google Drive pull (optional)
│   └── gmail.js          # Gmail pull (optional)
├── public/
│   └── index.html        # Entire frontend (single file)
├── scripts/
│   └── gmail-auth.js     # One-time OAuth (npm run gmail-auth)
├── data/                 # Optional: cache files for persistence
├── .env.example          # Template for environment config
└── README.md
```

### Notes

- `SPEND` in performance reports may include `$` and commas; the server stores a cleaned `SPEND_CLEAN` field.
- Campaigns missing from MASTER still appear with `campaignType: "unknown"` and `nxnId: null`.
- No auth, HTTPS, or database in this local setup. The structure supports adding SQLite or Postgres later without breaking the API.
- Never commit `.env`, `credentials.json`, or `token.json`.

---

*Built by the MediaJel engineering team.*
