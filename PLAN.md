# Campaign Dashboard — Development Plan

> **Branch:** `develop`
> **Author:** Kai Mediajel
> **Status:** Ready for implementation

This plan covers four feature areas. Implement them in order, committing after each section.

---

## 1. Report Column Additions

**Goal:** Add new metric columns to the weekly and monthly tables in the dashboard.

### Columns to add
| Column | Description | Formula |
|--------|-------------|---------|
| Clicks | Total ad clicks for the period | Raw metric from data |
| CTR | Click-through rate | `clicks / impressions * 100` → display as `X.XX%` |
| CPC | Cost per click | `spend / clicks` → display as `$X.XX` |
| CPM | Cost per thousand impressions | `spend / impressions * 1000` → display as `$X.XX` |
| Conversions | Total conversions for the period | Raw metric from data |
| Conv. Rate | Conversion rate | `conversions / clicks * 100` → display as `X.XX%` |

### Files to update

**`server.js`**
- In `getMockCampaignPerformance()`, add mock values for `clicks`, `conversions` to each entry in `weeks[]` and `months[]`
  - Clicks: `Math.floor(impressions * (0.01 + Math.random() * 0.02))` (1–3% CTR)
  - Conversions: `Math.floor(clicks * (0.03 + Math.random() * 0.05))` (3–8% conv rate)
- Derive CTR, CPC, CPM, convRate in the mock function and include them in each period object

**`public/index.html`**
- In the `renderTable()` call for weekly view: add 4 new column headers (`Clicks`, `CTR`, `CPC`, `CPM`, `Conversions`, `Conv Rate`) with `class: 'num'`
- In the row function for weekly, add the new cell values with appropriate formatting
- Repeat for the monthly view table
- Style: CTR and Conv Rate in the muted color; CPC/CPM formatted as currency

---

## 2. CSV & Excel File Upload

**Goal:** Replace the current JSON-only upload with support for `.csv` and `.xlsx` / `.xls` files, in addition to JSON.

### Expected file format
The uploaded CSV/Excel should have these columns (header row required):

```
period, impressions, impressionTarget, spend, revenue, clicks, conversions
```

- `period` = week label or month label (e.g. `Apr 1 – 7` or `Apr 2026`)
- All numeric columns are plain numbers (no `$` or `%` signs)

### Steps

**Install dependencies**
```bash
npm install xlsx csv-parse
```

**`server.js`**
1. Import `xlsx` and `csv-parse/sync` at the top
2. Update `multer` accepted file types (allow `.json`, `.csv`, `.xlsx`, `.xls`)
3. Refactor `POST /api/upload` into a parsing pipeline:
   - Detect file type by `req.file.mimetype` or extension
   - **JSON**: existing logic (parse directly)
   - **CSV**: use `csv-parse/sync` → `parse(buffer, { columns: true, skip_empty_lines: true })`
   - **Excel**: use `xlsx.read(buffer, { type: 'buffer' })` → take first sheet → `xlsx.utils.sheet_to_json(sheet)`
4. After parsing rows, compute derived fields per row:
   ```js
   const clicks = Number(row.clicks) || 0;
   const impressions = Number(row.impressions) || 0;
   const spend = Number(row.spend) || 0;
   const revenue = Number(row.revenue) || 0;
   const conversions = Number(row.conversions) || 0;
   row.roas = spend > 0 ? (revenue / spend).toFixed(2) : '0.00';
   row.pacingPct = impressions > 0 && row.impressionTarget > 0
     ? Math.round((impressions / Number(row.impressionTarget)) * 100) : 0;
   row.ctr = impressions > 0 ? ((clicks / impressions) * 100).toFixed(2) : '0.00';
   row.cpc = clicks > 0 ? (spend / clicks).toFixed(2) : '0.00';
   row.cpm = impressions > 0 ? ((spend / impressions) * 1000).toFixed(2) : '0.00';
   row.convRate = clicks > 0 ? ((conversions / clicks) * 100).toFixed(2) : '0.00';
   ```
5. Populate `uploadedPerformance` with `{ weekly: rows, monthly: rows, ... }` shaped to match the existing API response shape

**`public/index.html`**
- Update the file input: `accept=".json,.csv,.xlsx,.xls,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"`
- Update upload label text to: `JSON, CSV, or Excel file`
- Add a helper text below the upload bar showing the expected column names

---

## 3. Gmail Automation — Report Pulling

**Goal:** Add a server-side integration that checks a Gmail inbox for emails with CSV/Excel attachments and auto-imports the latest one.

### Setup requirements
1. Create a Google Cloud project and enable the Gmail API
2. Create OAuth 2.0 credentials (Desktop app type), download as `credentials.json` → place in project root (add to `.gitignore`)
3. Run the auth flow once to generate `token.json` (also in `.gitignore`)

**Add to `.gitignore`:**
```
credentials.json
token.json
uploads/
```

### Install dependencies
```bash
npm install googleapis
```

### New file: `gmail.js`
Create a module that exports:

```js
// gmail.js
const { google } = require('googleapis');
const fs = require('fs');
const path = require('path');

const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];
const TOKEN_PATH = path.join(__dirname, 'token.json');
const CREDS_PATH = path.join(__dirname, 'credentials.json');

async function getAuthClient() { /* load credentials, return OAuth2 client */ }

async function getLatestReportAttachment() {
  // 1. Search inbox for emails with subject matching "campaign report" (configurable)
  // 2. Find the most recent one with a .csv or .xlsx attachment
  // 3. Download the attachment buffer
  // 4. Return { buffer, filename, mimeType }
}

module.exports = { getLatestReportAttachment };
```

### `server.js` changes
1. Import `gmail.js`
2. Add new endpoint:
   ```
   POST /api/gmail-pull
   ```
   - Calls `getLatestReportAttachment()`
   - Feeds the buffer through the same CSV/Excel parsing logic used in `/api/upload`
   - Sets `uploadedPerformance` and returns `{ ok: true, filename, message }`
   - Returns 400 with error message if no attachment found or parse fails

### `public/index.html` changes
- Add a **"Pull from Gmail"** button next to the upload bar
- On click, `POST /api/gmail-pull` and refresh data on success
- Show status message (same `upload-status` element or a new one)
- Add a note: "Looks for the most recent email with a campaign report attachment"

---

## 4. Pacing & ROAS Calculation Updates

**Goal:** Replace the current simplistic mock calculations with accurate, configurable formulas.

### Current issues
- `pacingPct` is calculated as `actual / target * 100` but doesn't account for time elapsed in the period
- ROAS uses raw revenue/spend without considering attribution window or target ROAS

### Updated formulas

**Time-adjusted pacing (delivery pacing)**
```
expectedDelivery = impressionTarget * (daysElapsed / totalDaysInPeriod)
pacingPct = (impressionsDelivered / expectedDelivery) * 100
```
- If `pacingPct >= 95 && pacingPct <= 105` → On Track
- If `pacingPct > 105` → Ahead of Pace
- If `pacingPct < 95` → Behind Pace  *(change threshold from 98 to 95)*

**Spend pacing**
- Add a `spendPacingPct` field alongside impression pacing
- Formula: `(spendActual / (spendTarget * daysElapsed / totalDays)) * 100`
- Display in the Current Period section as a second pacing badge

**ROAS with target**
- Add a `roasTarget` field to campaign data (default: `2.5`)
- Color-code ROAS: green if `>= roasTarget`, amber if `>= roasTarget * 0.8`, red if below
- Show target next to ROAS value: e.g. `2.8x (target: 2.5x)`

### Files to update

**`server.js`**
- Add `roasTarget: 2.5` to the mock data root object
- Add `spendTarget` (monthly/weekly budget) to each period in the mock data
- Add `daysInPeriod` and `daysElapsed` to current period
- Recalculate `pacingPct` using the time-adjusted formula
- Add `spendPacingPct` to current, weekly, monthly objects

**`public/index.html`**
- Update `pacingClass()` threshold: `pct >= 95 && pct <= 105` (was 98)
- Update `pacingLabel()` threshold to match
- In `renderSummary()`: add a second metric card for Spend Pacing
- In ROAS metric card: show target and apply color based on target comparison
- In weekly/monthly tables: add a Spend Pacing column

---

## Suggested commit sequence

```
feat: add clicks, CTR, CPC, CPM, conversions columns to report tables
feat: support CSV and Excel file uploads with auto-calculation
feat: add Gmail integration to pull report attachments from inbox
feat: update pacing and ROAS calculations with time-adjusted formulas
```

---

## Notes for implementation
- Keep all uploaded data in-memory for now (no database needed)
- Gmail auth flow should print an auth URL to the console on first run; the user visits it, approves, and pastes the code back — standard OAuth desktop flow
- The Gmail search query should be configurable via an environment variable: `GMAIL_SEARCH_QUERY` (default: `subject:"campaign report" has:attachment`)
- All new dependencies must be added to `package.json` via `npm install` (do not manually edit `package.json`)
