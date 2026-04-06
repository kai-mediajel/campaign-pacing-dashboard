# Campaign Pacing Dashboard

Node.js **Express** app that replaces the Google Sheet workflow for **campaign pacing**, **ROAS**, and **report uploads**. Data lives in an **in-memory store** (resets on restart). Run locally on **http://localhost:3000** by default.

## Quick start

```bash
npm install
npm start
```

Open **http://localhost:3000**. Use the tabs: **Summary**, **Campaign Table**, **AuctionPlus**, **Upload Status**.

## Data flow (overview)

1. **Bi-weekly** (overwrite): MASTER CAMPAIGN ID JOIN LOOKUP, DSP CAMPAIGN ID AND NAME LOOKUPS, Campaign Start End.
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
| `POST` | `/api/gmail-pull` | Gmail stub (requires `credentials.json` + `token.json`; see below) |
| `GET` | `/api/health` | Health + `storeStatus` row counts |
| `GET` | `/api/campaign-performance` | Legacy JSON demo / uploaded override |

## Gmail automation (optional)

1. Create a Google Cloud project and enable the **Gmail API**.
2. Create **OAuth 2.0** credentials (Desktop app). Save as **`credentials.json`** in the project root.
3. Run a one-time OAuth flow to produce **`token.json`** (not included in this repo).

The **Pull from Gmail** button calls `POST /api/gmail-pull`. The current build verifies credentials and connectivity; full attachment download can be extended in `lib/gmail.js`.

## Configuration

- **Port:** `PORT` environment variable (default `3000`).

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
├── PLAN.md               # Implementation spec
└── README.md
```

## Notes

- **SPEND** in performance reports may include `$` and commas; the server stores **`SPEND_CLEAN`**.
- Campaigns missing from MASTER still appear with `campaignType: "unknown"` and `nxnId: null` where applicable.
- **No auth / HTTPS / database** in this local setup; the structure is meant to allow SQLite or Postgres later.
