# Campaign Pacing Dashboard — Executive Summary

## What Is This?

The Campaign Pacing Dashboard is a lightweight web app that runs on your laptop. It gives the MediaJel team a single place to check how digital advertising campaigns are performing — without opening multiple spreadsheets or logging into ad platforms.

Open it in your browser, upload a report file, and instantly see every live campaign's health: are we on pace? Are we spending too much or too little? Is our return on ad spend where it needs to be?

---

## What You'll See

When you open the dashboard you'll find three main views:

| View | What It Shows |
|---|---|
| **Summary** | A quick snapshot — total campaigns, how many are on/off pace, and a breakdown by campaign manager |
| **Campaign Table** | Every live campaign in one list, color-coded by health status, with pacing %, ROAS, impressions, and spend |
| **Campaign Detail** | Click any campaign row to drill into its full performance history |

### Pacing Status Colors

| Color | Meaning |
|---|---|
| 🟢 **Green** | On pace — delivering within 5% of the expected volume |
| 🟡 **Yellow** | Slightly off — worth monitoring |
| 🔴 **Red** | Significantly off — needs attention |

---

## Getting It Running (No Engineering Experience Required)

### What You'll Need First

Install these two free tools if you don't have them. Click the links, download, and follow the installer.

1. **Node.js (LTS version)** — [nodejs.org/en/download](https://nodejs.org/en/download)
2. **Git** — [git-scm.com/downloads](https://git-scm.com/downloads)

You only need to do this once.

### Four Steps to Launch

Open **Terminal** (Mac) or **PowerShell** (Windows) and run these commands one at a time:

**1. Download the app**
```bash
git clone https://github.com/MediaJel/campaign-pacing-dashboard.git
cd campaign-pacing-dashboard
```

**2. Install its dependencies** *(takes about a minute)*
```bash
npm install
```

**3. Start the app**
```bash
npm start
```

You'll see: `Server running at http://localhost:3000`

**4. Open your browser and go to:**
```
http://localhost:3000
```

That's it — the dashboard is running on your machine.

---

## Loading Data

The app starts empty. To see campaign data, go to the **Upload** tab in the sidebar and drag in any of these report files (CSV or Excel):

- Pacing Reports
- Advertiser Performance Reports
- MASTER Campaign Lookup
- CPM and AuctionPlus Budget files

The app automatically identifies the file type from its column headers — no configuration needed.

> **Tip:** If you have access to the MediaJel Google Workspace, the app can be configured to pull reports automatically from Gmail and Google Drive every morning. Ask an engineer to set that up.

---

## Stopping the App

Press **Ctrl + C** in the terminal window where the app is running.

> **Note:** Data loaded during a session is held in memory and will clear when the app stops. Each session starts fresh unless persistence is configured by an engineer.

---

## Getting Updates

To pull in the latest version of the app, run:
```bash
git pull
npm install
```

---

## Questions?

Contact the MediaJel engineering team.
