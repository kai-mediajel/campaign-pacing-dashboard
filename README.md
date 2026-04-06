# Simple Express App

A Node.js Express app that serves a **report-style dashboard** on **localhost:3000**, with status API and health check.

## Quick start

```bash
npm install
npm start
```

Then open **http://localhost:3000** in your browser.

## What you get

- **Home page** — Report dashboard showing server status, uptime, Node version, and platform.
- **Live data** — The page fetches `/api/status` to show current server info; use “Refresh report” to update.
- **API endpoints:**
  - `GET /` — HTML report page
  - `GET /api/status` — JSON: status, uptime, port, Node version, platform, timestamp
  - `GET /api/health` — JSON: `{ "healthy": true }` for monitoring
- **404 page** — Custom page for unknown routes.
- **Request logging** — Each request is logged to the console with method, path, and timestamp.

## Project structure

```
.
├── server.js           # Express server, routes, and APIs
├── package.json
├── public/
│   ├── index.html     # Report dashboard (main page)
│   └── 404.html       # Not found page
└── README.md
```

## Configuration

- **Port:** Default is `3000`. Override with the `PORT` environment variable, e.g. `PORT=4000 npm start`.

## Requirements

- Node.js 18 or newer
- npm (comes with Node)

## Details for this report

The dashboard is designed as a single-page “server report”:

1. **Status section** — Filled from `/api/status`: server state, port, uptime (e.g. `0h 2m 15s`), Node.js version, and OS platform.
2. **Endpoints section** — Links to `/`, `/api/status`, and `/api/health` with short descriptions.
3. **About section** — Short explanation of how the report works and how to run the app.

All styling is inline in `public/index.html` (dark theme, responsive). No build step or extra front-end dependencies.
