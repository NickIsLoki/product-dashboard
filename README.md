# reLink Product Dashboard — hosted site

The Product Dashboard workbook (`Product_Dashboard_2023.xlsb`) as a dashboard on Vercel, built the same way as the Inventory Health dashboard. Data is updated in the dashboard itself (**⬆ Update data**). Each person signs in with their own name and password. GitHub is the only storage: each update is one commit, and so is each flagged change, comment or status update. There's no database.

## What's in this repo

| Path | What it is |
|---|---|
| `index.html` | The dashboard app: Overview, Stages, Age, Channels, Materials, Listing Lines, Week over week, Changes. It loads its data from `data/` when it opens. |
| `engine.js`, `engine-worker.js` | Turns the workbook (or its sheets as .csv) into everything the dashboard shows. It runs in the browser of whoever clicks **Update data**. |
| `data/` | What everyone sees: `appdata.json` (every number and table), `units.b64` (every unit, for the click-through lists and the SKU look-up) and `latest.json` (which update is live and who published it). Replaced on every update. |
| `files/` | `run_state.json` (the week-over-week history, which the next update picks up automatically), `history/` with every past run, and `Product_Dashboard.xlsx` (the dashboard as a workbook, in the original layout). |
| `feedback/` | The Changes tab: `items.json` and screenshots in `img/`. The site creates it the first time someone flags something. |
| `login.html`, `middleware.js`, `api/` | Sign-in, the sign-in gate, the Changes API and publishing. Files starting with `_` are shared code. Same as Inventory Health. |
| `vercel.json`, `.vercelignore` | Security headers. Commits that only touch `feedback/` don't redeploy the site, and `tests/` isn't deployed. |
| `tests/` | Engine checks, the seed script and a local stand-in for Vercel + GitHub. See `tests/README.md`. |

The repo already holds data seeded from the May 11, 2026 workbook, with the W over W sheet's weeks 17–35 as the start of the history.

## One-time setup (about 15 minutes)

1. **The repo** is `NickIsLoki/product-dashboard`. Keep it **private**: it holds SKU-level inventory data and the team's notes.
2. **Create a GitHub token.** Settings → Developer settings → Fine-grained tokens → Generate. Repository access: **only this repo**. Permissions: **Contents: Read and write**. Copy the token.
3. **Import the repo into Vercel.** Add New → Project → import `product-dashboard`. Framework preset **Other**, no build command, output directory left as the root.
4. **Add the environment variables** (Vercel → Project → Settings → Environment Variables, **Production**):

   | Name | Value |
   |---|---|
   | `USERS` | Everyone who can sign in, as one line of JSON: `[{"id":"nick","name":"Nick Livingston","password":"…"},{"id":"shane","name":"Shane O'Brien","password":"…"}]`. People sign in with their id or first name. You can reuse the Inventory Health list. |
   | `AUTH_SECRET` | Any long random string, 40+ characters. Use a **different** one from Inventory Health. |
   | `GITHUB_TOKEN` | The token from step 2. |
   | `GITHUB_REPO` | `NickIsLoki/product-dashboard` |
   | `GITHUB_BRANCH` | Optional. Defaults to `main`. |
   | `VIEWER_PASSWORD` | Optional. A read-only password: viewers leave the name blank and can look and export, but not flag or publish. |

5. **Redeploy once** so the variables take effect, then open the site and sign in.

## Updating the data

1. **Refresh the workbook** from Salesforce as you do today (the Inventory, Material and LL queries), and save it. Or export those three queries as .csv.
2. **Drop it in.** On the site, click **⬆ Update data** and drop the workbook (`.xlsb` or `.xlsx`), or the .csv files. Sheets are recognised by their columns, with Salesforce API names (`LSC1__Stage__c`) or report labels (`Stage`).
3. **Set the data date** if you want a specific one. Left blank, it's the date the workbook was last saved.
4. **Check the numbers.** Click **Check and process**. Your browser does the work (10–40 seconds); nothing leaves your computer yet. Compare the new numbers with what's live, and read any warnings.
5. **Publish.** Tick any changes this update ships, then **Publish for everyone**. The site updates in about a minute, and the dialog says when it's live.

Only the inventory data is required. Leave out the Material or LL export and the last ones carry over, with a note saying from when. Updating twice on the same data date replaces that day's week-over-week column.

## What each tab shows

- **Overview** — available units and value, held, aged 120+, recycling, triage, eBay restricted and no-platform, then one card per hub, the change since the last update, and trend lines.
- **Stages** — the workbook's Stage block: every stage by hub, with Qty / List price / Cost / all three. Held quantity is its own row ("Hold for Order"). Triage queues underneath.
- **Age** — the Age block (0–30, 30–60, 60–120, 120+) for available stock, by hub; value by age; aged share by hub and by modality.
- **Channels** — channel family (Web / Auction / Telesales only / none), units assigned to each platform, the Listing Platforms combinations exactly as in the workbook, and eBay restricted. Live-on-channel checks stay on Inventory Health.
- **Materials** — no descriptions / with descriptions / missing dimension / missing ASP, materials in stock (sortable by value), modality and manufacturer.
- **Listing Lines** — TPS lines by status and type, and every line with how much of its material is available now.
- **Data** — every row behind the numbers: each Inventory unit with where it is counted, materials in stock, and listing lines. Search, filter, sort, export.
- **Week over week** — the W over W sheet continued: per hub and total, Available (Qty/Price/Cost), 90+ Days, Web, Auction, Awaiting Data Triage, eBay Restricted, plus materials.

Every underlined number opens its units. Every unit has an ⓘ (and the **Look up a SKU** box) showing where it landed and why. Every section has a **Why?** with the rule, the step-by-step counts and the fields used.

**Definitions match the original pivot.** Qty is accessible quantity; List price and Cost are Inventory List Price and Specific Cost × quantity. On the May 11 data, Available at Twinsburg (8,050 · $1,465,504.49 · $134,882.11) and ATL (3,501 · $481,579.19 · $10,960) match the workbook's own Product Dashboard sheet to the cent.

## The Changes loop

The same as Inventory Health: **Flag this** on any Why? panel or unit trace, or **⚑ Flag** in the header. The tab, section, unit, active filters and data date are recorded automatically, and you can paste screenshots. Items move Open → Agreed (needs a one-sentence decision) → Being built → Live — please check → Done or Reopened. **Export for Claude** gives a zip with `brief.md` and the screenshots. Claude changes `engine.js` / `index.html`, runs the tests, and the next **Update data** ships the items.

## Security

Same as Inventory Health. Everything needs sign-in: every page, data file, workbook, screenshot and API call. Sign-in lasts 30 days. The GitHub token stays on the server. Publishing is members-only and checked on the server: only the update's own files are accepted, each file's contents are checked, all must share one data date, and each upload gets a signed receipt that expires after 30 minutes.

## If something goes wrong

- **The sign-in page says the site isn't set up.** `USERS` or `AUTH_SECRET` is missing, or `USERS` isn't valid JSON.
- **The Changes tab or Publish says GitHub isn't connected.** Set `GITHUB_TOKEN` and `GITHUB_REPO`, then redeploy.
- **"No inventory data found."** The workbook's Inventory sheet (or the .csv) needs at least Name, Stage, Warehouse Name, Inventory List Price, Listing Platforms and Age. The message names the missing column.
- **Publish committed, but the site didn't update.** Check the deployment in Vercel. Any commit outside `feedback/` triggers a build.
- **A bad change got into `feedback/items.json`.** Every save is a commit, so restore the file from GitHub history.
