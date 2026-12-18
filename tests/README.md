# Tests

Run these after any change to `engine.js`, `index.html` or `api/`. They aren't deployed (`.vercelignore`).

Install SheetJS once for the Node scripts: `npm i --no-save xlsx@0.18.5`.

| Script | What it does |
|---|---|
| `node tests/check.cjs <workbook.xlsb>` | Recounts the workbook independently (available qty and value, held, aged 120+, eBay restricted, stage qty per hub) and checks the engine against it; checks age, family and platform rows add up to available; runs the .csv route and checks it gives identical numbers. Prints `All N checks passed.` |
| `node tests/build_data.cjs <workbook or .csv files> [--date YYYY-MM-DD] [--fresh]` | Runs the engine exactly as Update data does and writes `data/`, `files/run_state.json`, `files/history/` and `files/Product_Dashboard.xlsx`. `--fresh` ignores the existing history (it's re-seeded from the workbook's W over W sheet). Used to seed the repo. |
| `node tests/browser/server.mjs <site folder> <deploy folder> 8787` | A local stand-in for Vercel (middleware, `/api` functions, static files) and for GitHub (refs, trees, blobs, contents). A commit outside `feedback/` "redeploys" into the deploy folder. Set `USERS`, `AUTH_SECRET` (and optionally `VIEWER_PASSWORD`) first, then drive it with Playwright: sign in, open every tab, click through a matrix cell to its units and a unit trace, flag a change, run Update data with a workbook and publish, check the viewer lock-out and a phone-width layout. |
