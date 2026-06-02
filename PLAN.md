# Campaign Pacing Dashboard — Implementation Plan

> **Branch:** `develop`
> **Author:** Kai Mediajel
> **Last Updated:** 2026-04-06
> **Status:** Ready for implementation

This plan is derived from a full analysis of the live Google Sheet, all source report files, and the MASTER CAMPAIGN ID JOIN LOOKUP table. Every field name, join key, formula, and update pattern below has been verified against the actual data.

---

## Table of Contents

1. [System Architecture](#1-system-architecture)
2. [Source Reports — Exact Structures](#2-source-reports--exact-structures)
3. [Google Sheet Tabs — Exact Structures](#3-google-sheet-tabs--exact-structures)
4. [Join Key Logic](#4-join-key-logic)
5. [Calculation Formulas](#5-calculation-formulas)
6. [Server Implementation](#6-server-implementation)
7. [Dashboard UI](#7-dashboard-ui)
8. [File Upload Handling](#8-file-upload-handling)
9. [Gmail Automation](#9-gmail-automation)
10. [Bi-Weekly Reference Tables](#10-bi-weekly-reference-tables)
11. [Commit Sequence](#11-commit-sequence)

---

## 1. System Architecture

### Data Flow

```
AUTOMATED (Gmail — daily)
─────────────────────────────────────────────────────────────
Auction Plus - Report Daily         → Tab: Campaign Naming Lookup - AP  [OVERWRITE]
AP Campaigns YTD                    → Tab: NXN Data MTD AP               [APPEND]
Yesterday Spend Monitoring Copy     → Tab: NXN Report Data (Yesterday)   [OVERWRITE]

MANUAL UPLOAD (daily)
─────────────────────────────────────────────────────────────
Advertiser Performance Report       → Tab: Dashboard Reports Data        [APPEND]
Pacing Report                       → Tab: Dashboard Campaigns Table Data [APPEND]

MANUAL UPLOAD (bi-weekly)
─────────────────────────────────────────────────────────────
MASTER CAMPAIGN ID JOIN LOOKUP      → Tab: MASTER CAMPAIGN ID JOIN LOOKUP [OVERWRITE]
DSP CAMPAIGN ID AND NAME LOOKUPS    → Tab: DSP CAMPAIGN ID AND NAME LOOKUPS [OVERWRITE]
Campaign Start End                  → Tab: Campaign Start Date and End Date [OVERWRITE]

ALL TABS FEED INTO ↓
─────────────────────────────────────────────────────────────
Pacing Report tab  ←  The executive-facing output view
```

### What the App Must Do

The dashboard **replaces** the Google Sheet as the computation and display layer:

1. Store all uploaded report data in memory (keyed by upload date)
2. Join data across reports using the MASTER table as the bridge
3. Run the pacing formulas server-side
4. Serve the results in a clean, executive-facing UI

---

## 2. Source Reports — Exact Structures

### 2a. Auction Plus - Report Daily
**Gmail automated · OVERWRITE · ~54 rows per upload**

Raw headers (row 1 is metadata: `Data range: MM/DD/YYYY - MM/DD/YYYY | Currency: USD`):
```
advertiser_id
advertiser_name
insertion_order_name       ← join key (campaign name string)
impressions
clicks
actions                    ← conversions
advertiser_invoice         ← spend (raw float, e.g. 13525.019...)
advertiser_ecpm
advertiser_ecpc
```
- Cumulative data from campaign start → report date
- One row per insertion order (campaign-level, already aggregated)

---

### 2b. AP Campaigns YTD
**Gmail automated · APPEND · ~5,740 rows per upload (grows daily)**

Raw headers (row 1 is metadata):
```
data_date                  ← date of each row (MM/DD/YYYY)
advertiser_id
advertiser_name
insertion_order_id         ← NXN numeric ID — join key to MASTER.DSP_Insertion_Order_ID
insertion_order_name       ← campaign name string
packag_id
package_name
line_item_id
line_item_name
beacon_name
impressions
clicks
advertiser_invoice         ← spend
actions
advertiser_ecpm
advertiser_ecpc
shopping_cart_value
shopping_cart_value_cta
shopping_cart_value_vta
bids
win
measurable_imps
two_sec_viewable_imps
```
- **Line-item level** — must be grouped by `insertion_order_id` to get campaign totals
- Must skip metadata row 1 before parsing

---

### 2c. Yesterday Spend Monitoring Copy
**Gmail automated · OVERWRITE · ~106 rows per upload**

Tab **NXN Report Data (Yesterday)** — raw headers (row 1 may be metadata). Preferred layout (column **A** = Helper):

```
Helper                     ← =VLOOKUP(E2,'MASTER CAMPAIGN ID JOIN LOOKUP'!B:D,3,FALSE) — DSP Insertion Order ID (NXN ID)
data_date                  ← single date (yesterday)
advertiser_id
advertiser_name
insertion_order_name       ← lookup key for Helper / join fallback (campaign name string)
impressions                ← NXN yesterday impressions (column F)
advertiser_invoice         ← NXN yesterday spend (column G, raw float)
```

**Legacy 6-column export** (no Helper): same fields as above without the Helper column — detection still supported.

- Single day snapshot — used for NXN vs Dashboard discrepancy check
- Must skip metadata row 1 before parsing

---

### 2d. Advertiser Performance Report (PerformanceReport)
**Manual daily · APPEND · ~11,000+ rows per upload (full YTD dump each time)**

Tab **Dashboard Reports Data** — raw headers (row 1 is the header — NO metadata row):
```
DATE                       ← YYYY-MM-DD format
ORDER ID                   ← Dashboard hash ID — join key to MASTER.Dashboard_Campaign_ID (column B in sheet parity)
CAMPAIGN ORDER NAME        ← campaign name string
IMPRESSIONS
CLICKS
CTR                        ← formatted as "0.156%" — strip % before using
TRANSACTIONS
REVENUE                    ← numeric float
SPEND                      ← ⚠️ formatted as "$196.83" — strip "$" and "," before using
SIGNUPS
SESSIONS
ORGS
```

**Additional columns** (sheet formulas — server mirrors in `lib/performanceEnrich.js` after each Performance ingest, and refreshes when MASTER or NXN Data MTD AP / AP YTD is uploaded):

| Column | Formula / rule |
|--------|----------------|
| `Notes` | From MASTER row matching `ORDER ID` to `Dashboard Campaign ID` |
| `Campaign Type` | `=VLOOKUP(B:B,'MASTER CAMPAIGN ID JOIN LOOKUP'!C:E,3,FALSE)` — lookup `ORDER ID` in column C, return column E |
| `Month` | `=EOMONTH(A2,-1)+1` — first calendar day of the month of `DATE` (ISO `YYYY-MM-01`) |
| `Helper (NXN ID)` | `=VLOOKUP(B2,'MASTER CAMPAIGN ID JOIN LOOKUP'!C:D,2,FALSE)` — DSP Insertion Order ID |
| `SPEND (CLEAN USE THIS)` | If `Campaign Type` is AuctionPlus: `SUMIFS` on NXN Data MTD AP `advertiser_invoice` where `data_date` = `DATE` and `insertion_order_id` = `Helper (NXN ID)`; else use cleaned `SPEND`. Also written to `SPEND_CLEAN` for ROAS. |

> ⚠️ **Critical:** Raw `SPEND` has dollar signs and commas. Non–AuctionPlus rows use cleaned `SPEND` for `SPEND (CLEAN USE THIS)` / `SPEND_CLEAN`.

- Each upload is a full YTD history — **append** with deduplication: **no two rows with the same `DATE` + `ORDER ID`** (last row wins within a batch and vs. store).
- ROAS source: `REVENUE / SPEND_CLEAN` per campaign, filtered to current flight date range

---

### 2e. Pacing Report
**Manual daily · APPEND · ~150 rows per upload**

Raw headers (row 1 is the header — NO metadata row):
```
Campaign                   ← campaign name string — join key
Status                     ← LIVE | PAUSED | ARCHIVED | APPROVED | LIVE_APPROVED
Days Into Flight           ← integer
Days Left                  ← integer
Expected Imps              ← formatted with commas e.g. "22,222" — strip commas
Actual Imps                ← formatted with commas — strip commas
Imps Left                  ← formatted with commas — strip commas
Imps Yesterday             ← integer
Daily Avg Left             ← formatted with commas — strip commas
ROAS                       ← float
CTR                        ← float (e.g. 0.015 = 1.5%)
Pace (All-time)            ← float (e.g. 1.136 = 113.6%)
Pace (Yesterday)           ← float
Pace (2 days ago)          ← float
Pace (3 days ago)          ← float
Pace (4 days ago)          ← float
Pace (5 days ago)          ← float
Pace (6 days ago)          ← float
Pace (7 days ago)          ← float
endDate                    ← ISO date string e.g. "2026-05-02T23:59:59.999Z"
```
- When appending, add a `dateAdded` field (today's date) to each row
- The `Pace (All-time)` = primary pacing metric displayed in the dashboard

---

### 2f. Campaign Start End (bi-weekly)
**Manual bi-weekly · OVERWRITE · ~233 rows**

Raw headers (row 1 is the header):
```
[unnamed col 0]            ← Dashboard hash ORDER ID — same as PerformanceReport ORDER ID
Campaign Title             ← campaign name string
Org Name                   ← client/advertiser name
Start Date                 ← MM/DD/YYYY
End Date                   ← MM/DD/YYYY
Start Date (CLEAN)         ← M/D/YYYY (use this one)
End Date (CLEAN)           ← M/D/YYYY (use this one)
```
- The unnamed first column IS the Dashboard ORDER ID (hash)
- Use `Start Date (CLEAN)` and `End Date (CLEAN)` for date parsing

---

## 3. Google Sheet Tabs — Exact Structures

### 3a. Dashboard Campaigns Table Data
Accumulated daily appends of the Pacing Report upload. The sheet adds these columns via formula:

| Column | Source |
|--------|--------|
| `Date Added` | Date of upload (added by sheet) |
| `Helper (NXN ID Key)` | VLOOKUP from MASTER via campaign name → DSP Insertion Order ID |
| `Campaign` | From raw upload |
| `Status` | From raw upload |
| `Helper (Dashboard Campaign ID Key)` | VLOOKUP from MASTER via campaign name → Dashboard Campaign ID |
| `Days Into Flight` through `Pace (Yesterday)` | From raw upload |
| `Start Date` | VLOOKUP from Campaign Start End via Dashboard Campaign ID |
| `End Date` | VLOOKUP from Campaign Start End via Dashboard Campaign ID |

**The app must replicate this:** when a Pacing Report is uploaded, resolve `NXN ID` and `Dashboard ID` from the MASTER table, and `Start/End Date` from Campaign Start End.

---

### 3b. Dashboard Reports Data
Accumulated appends of the Performance Report upload. The sheet adds:

| Column | Source |
|--------|--------|
| `Notes` | Manual annotation |
| `Campaign Type` | VLOOKUP from MASTER via ORDER ID → Campaign Type |
| `Month` | Derived from DATE column |
| `Helper (NXN ID)` | VLOOKUP from MASTER via ORDER ID → DSP Insertion Order ID |
| **`SPEND (CLEAN USE THIS)`** | `=VALUE(SUBSTITUTE(SUBSTITUTE(SPEND,"$",""),",",""))` |

**The app must replicate this:** strip `$` and `,` from SPEND before storing.

---

### 3c. NXN Report Data (Yesterday)
The Yesterday Spend upload. The sheet adds:

| Column | Source |
|--------|--------|
| `Helper` | `=VLOOKUP(E2,'MASTER CAMPAIGN ID JOIN LOOKUP'!B:D,3,FALSE)` — DSP Insertion Order ID (NXN numeric ID) from `insertion_order_name` in column E |

**The app must replicate this:** match yesterday rows by `Helper` (NXN ID) when present, else by `insertion_order_name`; resolve NXN ID from MASTER when needed.

---

### 3d. Campaign Naming Lookup - AP
The Auction Plus Daily upload restructured. The sheet maps:

| Column | Source |
|--------|--------|
| `Helper (NXN ID Key)` | Campaign name (used as lookup key) |
| `Helper put in Column B` | Same — second reference column |
| `impressions`, `clicks`, `actions`, `advertiser_invoice`, `advertiser_ecpm`, `advertiser_ecpc` | From raw upload |

---

### 3e. NXN Data MTD AP
The AP Campaigns YTD upload. The sheet adds:

| Column | Source |
|--------|--------|
| `Month` | Derived from `data_date` |

All other columns are verbatim from the raw upload.

---

## 4. Join Key Logic

### The MASTER CAMPAIGN ID JOIN LOOKUP table
This is the single source of truth for ID resolution. Always query it first.

**Columns:**
```
Dashboard Campaign Names       ← Dashboard-side name (may differ from DSP name)
DSP Insertion Order Names      ← NXN/DSP-side name
Dashboard Campaign ID          ← hash (e.g. cmkzph04kbf1p0b72ym8pz241)
DSP Insertion Order ID         ← numeric NXN ID (e.g. 1610352832)
Campaign Type                  ← CPM | AuctionPlus | Variable Flight Budgets
Notes
```

### Join map

```
PerformanceReport.ORDER_ID
      ↕ (same key)
Campaign Start End.[col 0]
      ↕ (via MASTER)
MASTER.Dashboard_Campaign_ID
      ↕ (same row in MASTER)
MASTER.DSP_Insertion_Order_ID
      ↕ (same key)
Pacing Report.Helper(NXN ID Key)  [col 0 in Pacing Report tab]
      ↕ (same key)
AP Campaigns YTD.insertion_order_id
      ↕ (same key)
NXN Report Data (Yesterday).Helper  [col 0]
```

### Resolution algorithm (server-side)

```js
// When a campaign name is known but IDs are not:
function resolveIDs(campaignName, masterTable) {
  // Try Dashboard name first
  let row = masterTable.find(r => r.dashboardName === campaignName);
  // Fallback to DSP name
  if (!row) row = masterTable.find(r => r.dspName === campaignName);
  return row ? { nxnId: row.dspInsertionOrderId, dashId: row.dashboardCampaignId, type: row.campaignType } : null;
}

// When Dashboard ORDER ID is known:
function resolveByDashId(dashId, masterTable) {
  return masterTable.find(r => r.dashboardCampaignId === dashId) || null;
}

// When NXN numeric ID is known:
function resolveByNxnId(nxnId, masterTable) {
  return masterTable.find(r => r.dspInsertionOrderId === String(nxnId)) || null;
}
```

### Known gaps (handle gracefully, do not error)
- New campaigns (started after last bi-weekly MASTER update) → store data, show "ID pending" in UI
- Older ended campaigns not in current Campaign Start End → use `endDate` from Pacing Report upload directly
- 19 campaigns in Pacing Report not yet in MASTER as of 2026-04-05 → these are all campaigns started after March 2026

---

## 5. Calculation Formulas

All formulas are verified from the Pacing Report tab in the Google Sheet.

### 5a. Core Pacing Formula
```
Pacing % (All-time) = Actual Imps ÷ Expected Imps
```
Where:
```
Expected Imps = (Total Impression Budget ÷ Total Days in Flight) × Days Elapsed
Days Elapsed  = Days Into Flight  (from Pacing Report upload — pre-calculated)
```
> The Pacing Report upload already delivers `Pace (All-time)` pre-calculated.
> For display, multiply by 100 to get percentage.

### 5b. Pacing Label Thresholds
```
Green  (On Track / Controlled):  95% ≤ pacing ≤ 105%
Yellow (Warning):                85% ≤ pacing < 95%  OR  105% < pacing ≤ 115%
Red    (Critical):               pacing < 85%         OR  pacing > 115%
```

### 5c. Remarks Classification
| Remark | Condition |
|--------|-----------|
| On Pace | Green pacing |
| Slight Underpace | Yellow, below 95% |
| Slow Delivery | Consistently below 85% for 3+ days |
| Controlled Underpace | Red but intentional (Variable Flight budget type) |
| Overpaced Spend | Spend pacing > impression pacing by >15% |
| Controlled Overpace | Above 105% but within acceptable range |
| Pacing Jump | Large single-day spike vs prior average |
| Critical | Red pacing AND no offsetting factor |

### 5d. ROAS Formula
```
ROAS = Total Revenue ÷ Total Spend (CLEAN)
```
- Filter `Dashboard Reports Data` by `ORDER ID` matching the campaign
- Filter rows where `DATE` falls within current flight `Start Date (CLEAN)` → `End Date (CLEAN)`
- Sum `REVENUE` and `SPEND (CLEAN USE THIS)` across those rows
- `ROAS = SUM(REVENUE) / SUM(SPEND_CLEAN)`

### 5e. Shortfall & Daily Target
```
Shortfall          = Actual Imps − Expected Imps
Optimize Daily     = (Imps Left + |Shortfall|) ÷ 3   (next 3-day correction for underpacing)
Normal Daily Avg   = Imps Left ÷ Days Left            (for on-pace or overpacing campaigns)
```

### 5f. OTI Pacing (Over-Target Impression)
```
OTI Pacing % = Actual Imps ÷ Total Impression Budget × 100
```
This shows what % of the total campaign budget has been consumed.

### 5g. 7-Day Rolling Pacing
Use `Pace (Yesterday)` through `Pace (7 days ago)` columns from the Pacing Report upload directly.
Average the non-zero values for trending display.

### 5h. NXN vs Dashboard Discrepancy
```
Discrepancy % = (NXN Imps Yesterday − Dashboard Imps Yesterday) ÷ Dashboard Imps Yesterday × 100
```
- NXN Imps Yesterday: from NXN Report Data (Yesterday), matched by NXN ID
- Dashboard Imps Yesterday: `Imps Yesterday` column from Pacing Report upload

---

## 6. Server Implementation

### 6a. In-Memory Data Store
```js
// server.js — data store structure
const store = {
  // Bi-weekly reference tables
  master: [],          // MASTER CAMPAIGN ID JOIN LOOKUP rows
  dspLookup: [],       // DSP CAMPAIGN ID AND NAME LOOKUPS rows
  campaignDates: [],   // Campaign Start End rows

  // Daily appended data
  performanceData: [], // Dashboard Reports Data (full history, deduplicated)
  pacingData: [],      // Dashboard Campaigns Table Data (appended daily)
  nxnMtdAP: [],        // NXN Data MTD AP (appended)

  // Daily overwrite data
  apNaming: [],        // Campaign Naming Lookup - AP (overwritten)
  nxnYesterday: [],    // NXN Report Data (Yesterday) (overwritten)

  // Upload log
  uploadLog: [],       // { filename, type, uploadedAt, rowCount }
};
```

### 6b. Dependencies to Install
```bash
npm install xlsx csv-parse multer
```
(`multer` is already installed)

### 6c. File Type Detection & Routing
```js
// Detect which report type was uploaded based on headers
function detectReportType(headers) {
  const h = headers.map(x => x?.toString().trim().toLowerCase());
  if (h.includes('insertion_order_name') && h.includes('advertiser_ecpm') && !h.includes('data_date'))
    return 'AP_DAILY';                          // Auction Plus - Report Daily
  if (h.includes('data_date') && h.includes('insertion_order_id') && h.includes('two_sec_viewable_imps'))
    return 'AP_YTD';                            // AP Campaigns YTD
  if (h.includes('data_date') && h.includes('insertion_order_name') && h.includes('helper') && h.length === 7)
    return 'NXN_YESTERDAY';                     // Yesterday Spend (with Helper)
  if (h.includes('data_date') && h.includes('insertion_order_name') && h.length === 6)
    return 'NXN_YESTERDAY';                     // Yesterday Spend (legacy, no Helper)
  if (h.includes('date') && h.includes('order id') && h.includes('revenue'))
    return 'PERFORMANCE';                       // Advertiser Performance Report
  if (h.includes('campaign') && h.includes('pace (all-time)') && h.includes('enddate'))
    return 'PACING';                            // Pacing Report
  if (h.includes('dashboard campaign names') && h.includes('dsp insertion order id'))
    return 'MASTER';                            // MASTER CAMPAIGN ID JOIN LOOKUP
  if (h.includes('campaign title') && h.includes('start date (clean)'))
    return 'CAMPAIGN_DATES';                    // Campaign Start End
  if (h.includes('dsp campaign id') || h.includes('dsp name'))
    return 'DSP_LOOKUP';                        // DSP CAMPAIGN ID AND NAME LOOKUPS
  return null;
}
```

### 6d. CSV/Excel Parsing Pipeline
```js
// For every uploaded file:
// 1. Detect file format (CSV vs XLSX)
// 2. Parse into array of row arrays
// 3. Skip metadata row if present (row 1 starts with "Data range:")
// 4. Detect report type from headers
// 5. Clean numeric fields
// 6. Route to correct store update function
// 7. Rebuild computed fields (IDs from MASTER, cleaned SPEND, etc.)
```

### 6e. Field Cleaning Rules
```js
function cleanRow(row, type) {
  if (type === 'PERFORMANCE') {
    row.SPEND_CLEAN = parseFloat((row.SPEND || '0').toString().replace(/[$,]/g, '')) || 0;
    row.CTR_CLEAN   = parseFloat((row.CTR   || '0').toString().replace(/%/g, ''))   || 0;
    row.REVENUE     = parseFloat(row.REVENUE) || 0;
    row.IMPRESSIONS = parseInt(row.IMPRESSIONS) || 0;
  }
  if (type === 'PACING') {
    row['Expected Imps'] = parseInt((row['Expected Imps'] || '0').toString().replace(/,/g, '')) || 0;
    row['Actual Imps']   = parseInt((row['Actual Imps']   || '0').toString().replace(/,/g, '')) || 0;
    row['Imps Left']     = parseInt((row['Imps Left']     || '0').toString().replace(/,/g, '')) || 0;
    row['Daily Avg Left']= parseInt((row['Daily Avg Left']|| '0').toString().replace(/,/g, '')) || 0;
    row['Pace (All-time)']= parseFloat(row['Pace (All-time)']) || 0;
  }
  return row;
}
```

### 6f. Deduplication for APPEND tabs
```js
// Dashboard Reports Data: deduplicate by DATE + ORDER ID
function upsertPerformance(newRows) {
  const key = r => `${r.DATE}||${r['ORDER ID']}`;
  const existing = new Map(store.performanceData.map(r => [key(r), r]));
  newRows.forEach(r => existing.set(key(r), r));
  store.performanceData = [...existing.values()];
}

// Dashboard Campaigns Table Data: append with dateAdded stamp
function appendPacingData(newRows, uploadDate) {
  newRows.forEach(r => { r.dateAdded = uploadDate; });
  store.pacingData.push(...newRows);
}

// NXN Data MTD AP: deduplicate by data_date + insertion_order_id + line_item_id
function upsertNxnMtdAP(newRows) {
  const key = r => `${r.data_date}||${r.insertion_order_id}||${r.line_item_id}`;
  const existing = new Map(store.nxnMtdAP.map(r => [key(r), r]));
  newRows.forEach(r => existing.set(key(r), r));
  store.nxnMtdAP = [...existing.values()];
}
```

### 6g. API Endpoints

```
POST /api/upload
  - Accepts multipart/form-data, field "file"
  - Accepts .csv, .xlsx, .xls
  - Auto-detects report type from headers
  - Returns { ok, reportType, rowCount, uploadedAt }

GET /api/campaigns
  - Returns computed pacing data for all LIVE/APPROVED campaigns
  - Joins: MASTER + Campaign Dates + Performance + Yesterday NXN
  - Returns array of campaign objects (see schema below)

GET /api/summary
  - Returns aggregate counts: total campaigns, on-pace, behind, critical
  - Grouped by: all campaigns, CPM only, AuctionPlus only
  - Pacing % by assignee

GET /api/campaign/:nxnId
  - Returns full detail for one campaign including 7-day trend

GET /api/upload-status
  - Returns uploadLog: what has been uploaded and when

GET /api/health
  - { healthy: true, storeStatus: { master: N, pacing: N, performance: N, ... } }
```

### 6h. Campaign Object Schema (API response)
```json
{
  "nxnId": "1610436880",
  "dashboardId": "cmnjhvv2vlde80b17n5ep7r4v",
  "campaign": "2002475: MJ: Feel Karaoke-Retargeting-DIS-260403",
  "status": "LIVE",
  "campaignType": "CPM",
  "assignee": "Charis",
  "accountManager": "charis@mediajel.com",
  "flightStart": "2026-04-03",
  "flightEnd": "2026-05-02",
  "daysInFlight": 30,
  "daysLeft": 27,
  "daysElapsed": 3,
  "impressionBudget": 97539,
  "actualImps": 3991,
  "expectedImps": 9754,
  "impsLeft": 93548,
  "impsYesterday": 1900,
  "dailyAvgLeft": 3465,
  "pacingPct": 0.4093,
  "pacingLabel": "Red",
  "remarks": "Critical",
  "shortfall": -5763,
  "optimizeDailyTarget": 33104,
  "roas": 2.84,
  "ctr": 0.0201,
  "nxnImpsYesterday": 1945,
  "nxnSpendYesterday": 2.29,
  "discrepancyPct": 2.37,
  "pacingTrend": [0.41, 0.40, 0.39, 0.38, 0, 0, 0],
  "totalSpend": 9150.00,
  "totalRevenue": 25986.00,
  "otiBudgetPct": 0.041
}
```

---

## 7. Dashboard UI

### 7a. Layout — 4 Views (tabs at top)

```
[ Summary ] [ Campaign Table ] [ AuctionPlus ] [ Upload Status ]
```

### 7b. Summary View
- **4 stat cards at top:** Total Campaigns | On Pace | Behind | Critical
- **Pacing distribution bar:** % Green / Yellow / Red across all LIVE campaigns
- **By Assignee table:** Assignee | Campaigns | On Pace % | Critical Count
- **By Campaign Type:** CPM | AuctionPlus | Variable — with on-pace %

### 7c. Campaign Table View (main executive view)
Replicates the Pacing Report tab. Columns:

| Column | Source | Notes |
|--------|--------|-------|
| Campaign | Pacing Report | Strip order ID prefix for display, show full on hover |
| Type | MASTER | CPM / AP / Variable |
| Status | Pacing Report | LIVE / PAUSED / APPROVED badge |
| Flight | Campaign Dates | Start → End |
| Days Left | Pacing Report | Color red if < 7 |
| Actual Imps | Pacing Report | Formatted with commas |
| Expected Imps | Pacing Report | Formatted with commas |
| Pacing % | Pacing Report | `Pace (All-time)` × 100, color-coded badge |
| Remarks | Calculated | From pacing thresholds |
| ROAS | Calculated | From Performance Report filtered to flight |
| Imps Yesterday | Pacing Report | |
| Daily Avg Left | Pacing Report | |
| NXN Discrepancy | Calculated | NXN vs Dashboard yesterday delta |
| Assignee | Pacing Report | |

**Filters:** Status | Campaign Type | Assignee | Pacing Label | Search by name

**Sorting:** Click any column header

### 7d. AuctionPlus View
Same table but filtered to AuctionPlus campaigns only, with additional columns:
- `Actions` (conversions) from AP Campaigns YTD aggregated by insertion_order_id
- `eCPM` and `eCPC` from AP Daily

### 7e. Upload Status View
Shows the upload log:
- Report type | Filename | Upload time | Row count | Status
- Visual indicator for each of the 5 daily reports: uploaded today ✅ / not yet ⚠️
- Last upload time per report type

### 7f. Pacing Badge Colors
```css
/* Reuse existing CSS variables, update thresholds */
.pacing-badge.green  { background: rgba(52,211,153,0.2); color: var(--green); }  /* 95–105% */
.pacing-badge.yellow { background: rgba(251,191,36,0.2);  color: var(--amber); } /* 85–94% or 106–115% */
.pacing-badge.red    { background: rgba(248,113,113,0.2); color: var(--red);   } /* <85% or >115% */
```

---

## 8. File Upload Handling

### 8a. Single Upload Endpoint — Auto-Detection
The user uploads one file at a time. The server detects the type automatically.
No need for the user to specify which report they're uploading.

### 8b. Supported Formats
- `.csv` — parse with `csv-parse/sync`, skip row 1 if it starts with `Data range:`
- `.xlsx` / `.xls` — parse with `xlsx` library, take first sheet, `sheet_to_json`

### 8c. Upload UI
```
┌─────────────────────────────────────────────────────────┐
│  Upload Report                                          │
│  ─────────────────────────────────────────────────────  │
│  [Choose File]  (.csv, .xlsx, .xls)                     │
│  [Upload & Process]                                     │
│                                                         │
│  ✅ Pacing Report         uploaded 2 min ago (150 rows) │
│  ✅ Performance Report    uploaded 5 min ago (11k rows) │
│  ⚠️  MASTER JOIN LOOKUP   not uploaded today            │
│  ✅ Campaign Start End    uploaded 3 days ago           │
│  ⚠️  AP Campaigns YTD    not uploaded today             │
│  ⚠️  Yesterday Spend     not uploaded today             │
│  ⚠️  AP Report Daily     not uploaded today             │
└─────────────────────────────────────────────────────────┘
```

---

## 9. Gmail Automation

### 9a. Setup
1. Create Google Cloud project, enable Gmail API
2. Create OAuth 2.0 credentials (Desktop app), save as `credentials.json` → add to `.gitignore`
3. Run auth flow once → generates `token.json` → add to `.gitignore`

Add to `.gitignore`:
```
credentials.json
token.json
uploads/
```

### 9b. Install
```bash
npm install googleapis
```

### 9c. New file: `gmail.js`
```js
const { google } = require('googleapis');
const fs = require('fs');
const path = require('path');

const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];
const TOKEN_PATH = path.join(__dirname, 'token.json');
const CREDS_PATH = path.join(__dirname, 'credentials.json');

// Email search queries per report type (configurable via env vars)
const SEARCH_QUERIES = {
  AP_DAILY:      process.env.GMAIL_QUERY_AP_DAILY     || 'subject:"Auction Plus" filename:csv',
  AP_YTD:        process.env.GMAIL_QUERY_AP_YTD       || 'subject:"AP Campaigns YTD" filename:csv',
  NXN_YESTERDAY: process.env.GMAIL_QUERY_NXN_YEST     || 'subject:"Yesterday Spend Monitoring" filename:csv',
};

async function getAuthClient() { /* load token.json, return OAuth2 client */ }

async function getLatestAttachment(query) {
  // 1. Search Gmail for emails matching query
  // 2. Take most recent email with CSV attachment
  // 3. Download and return { buffer, filename, mimeType }
}

async function pullAllDailyReports() {
  const results = {};
  for (const [type, query] of Object.entries(SEARCH_QUERIES)) {
    results[type] = await getLatestAttachment(query);
  }
  return results;
}

module.exports = { pullAllDailyReports, getLatestAttachment };
```

### 9d. New endpoint: `POST /api/gmail-pull`
- Calls `pullAllDailyReports()`
- Feeds each buffer through the same upload pipeline as manual uploads
- Returns `{ ok, results: [{ type, filename, rowCount }] }`

### 9e. Gmail Pull button in UI
```
[ Pull from Gmail ]   — triggers POST /api/gmail-pull
                         Shows per-report status as each one resolves
```

---

## 10. Bi-Weekly Reference Tables

These are uploaded manually every ~2 weeks. The server stores them persistently (in-memory with last-upload timestamp).

### MASTER CAMPAIGN ID JOIN LOOKUP
**Exact columns in upload file:**
```
Dashboard Campaign Names
DSP Insertion Order Names
Dashboard Campaign ID (called Campaign Order ID)    ← hash
DSP Insertion Order ID                              ← numeric NXN ID
Campaign Type
Notes
```
On upload: overwrite `store.master` entirely, log upload timestamp.

### DSP CAMPAIGN ID AND NAME LOOKUPS
Upload → overwrite `store.dspLookup`. Used for display name resolution.

### Campaign Start End
**Exact columns:**
```
[col 0 unnamed]    ← Dashboard ORDER ID hash
Campaign Title
Org Name
Start Date
End Date
Start Date (CLEAN)   ← use this
End Date (CLEAN)     ← use this
```
On upload: overwrite `store.campaignDates` entirely.

---

## 11. Commit Sequence

Implement and commit in this order:

```
1. feat: add data store, CSV/XLSX parser, and report auto-detection
2. feat: implement upload endpoint with type detection and field cleaning
3. feat: add MASTER join lookup and ID resolution logic
4. feat: implement /api/campaigns with pacing calculations and ROAS join
5. feat: implement /api/summary aggregate endpoint
6. feat: rewrite dashboard UI — summary view and campaign table
7. feat: add AuctionPlus view and upload status view
8. feat: add Gmail pull endpoint and UI button
9. feat: add bi-weekly reference table upload support
10. chore: update README with data flow and upload instructions
```

---

## Notes for Cursor

- **Do not modify** the `.gitignore`, `credentials.json`, or `token.json` paths
- **Always use** `SPEND (CLEAN USE THIS)` logic — raw SPEND has `$` signs
- **Always skip** metadata row 1 for NXN reports (starts with `Data range:`)
- **Graceful nulls** — many campaigns will have `#N/A`, `#VALUE!`, `#DIV/0!` in source data; treat all as `null` or `0` depending on context, never crash
- **MASTER table gaps** — campaigns not in MASTER should display with `type: "unknown"` and `nxnId: null`, not throw an error
- **AuctionPlus pacing** — impression pacing is less meaningful for AP campaigns; always show campaign type badge so executives can contextualize
- **Local only for now** — no auth, no HTTPS, no database; all state is in-memory and resets on restart. Design cleanly so a persistence layer (SQLite or Postgres) can be added later without restructuring the API
