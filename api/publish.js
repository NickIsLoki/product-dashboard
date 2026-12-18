// Members only. "Update data" in the dashboard stages each output here, then commits them in one commit
// (Vercel redeploys on it) and marks the changes this update ships as "Live — please check" in the same commit.
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { session } from './_auth.js';
import { configured, commit, gh, HttpError } from './_git.js';

const RULES = [
  { test: /^appdata_(\d{4}-\d{2}-\d{2})\.json$/i, path: () => ['data/appdata.json'], kind: 'app',
    check: b => { try { const j = JSON.parse(b.toString('utf8')); return !!(j.kpi && j.meta && j.meta.data_date && j.stage && j.hubs && j.history); } catch { return false; } } },
  { test: /^units_(\d{4}-\d{2}-\d{2})\.b64$/i, path: () => ['data/units.b64'], kind: 'units', check: b => /^H4sI[A-Za-z0-9+/=]+$/.test(b.toString('ascii').trim()) },
  { test: /^run_state_(\d{4}-\d{2}-\d{2})\.json$/i, path: d => ['files/run_state.json', `files/history/run_state_${d}.json`], kind: 'state',
    check: b => { try { const j = JSON.parse(b.toString('utf8')); return !!(j.version && Array.isArray(j.history)); } catch { return false; } } },
  { test: /Product_Dashboard_(\d{4}-\d{2}-\d{2})\.xlsx$/i, path: () => ['files/Product_Dashboard.xlsx'], kind: 'workbook', check: b => b[0] === 0x50 && b[1] === 0x4b },
];function appInfo(buf) {                       // engine version and data date from the published data
  try { const d = JSON.parse(buf.toString('utf8')); const m = d.meta || {}; return { kit: m.engine || null, data_date: m.data_date || null }; } catch { return {}; }
}
// Step 1 (one request per file, so no request nears Vercel's 4.5 MB limit): check the file, store it as a GitHub
// blob, and return a receipt signed with AUTH_SECRET. Step 2: commit only files with a valid receipt.
const signR = o => { const p = Buffer.from(JSON.stringify(o)).toString('base64url'); return p + '.' + crypto.createHmac('sha256', process.env.AUTH_SECRET).update('publish:' + p).digest('base64url'); };
function readR(t) {
  const [p, sg] = String(t || '').split('.'); if (!p || !sg) return null;
  const good = crypto.createHmac('sha256', process.env.AUTH_SECRET).update('publish:' + p).digest(); const got = Buffer.from(sg, 'base64url');
  if (got.length !== good.length || !crypto.timingSafeEqual(got, good)) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch { return null; }
}
async function stageFile(f) {
  const rule = RULES.find(r => r.test.test(f.name || ''));
  if (!rule) throw new HttpError(400, `${f.name}: not a refresh output`, 'bad_files');
  let buf; try { buf = zlib.gunzipSync(Buffer.from(f.gz || '', 'base64')); } catch { throw new HttpError(400, `${f.name}: could not read`, 'bad_files'); }
  if (!rule.check(buf)) throw new HttpError(400, `${f.name}: contents don’t look right`, 'bad_files');
  const date = f.name.match(rule.test)[1];
  const blob = await gh('/git/blobs', { content: buf.toString('base64'), encoding: 'base64' });
  return { name: f.name, kind: rule.kind, date, paths: rule.path(date), sha: blob.sha, info: rule.kind === 'app' ? appInfo(buf) : null, exp: Date.now() + 30 * 60e3 };
}
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const s = session(req);
  if (!s || s.role !== 'member') return res.status(403).json({ error: 'members_only', message: 'Sign in with your own account to publish.' });
  if (!configured()) return res.status(500).json({ error: 'not_configured', message: 'GitHub isn’t connected: set GITHUB_TOKEN and GITHUB_REPO in Vercel.' });
  // A page opened before the latest deployment may carry old logic: it must reload before publishing.
  const live = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || '';
  const theirs = req.headers['x-deployment'];
  if (live && (theirs === undefined || (theirs && theirs !== live)))
    return res.status(409).json({ error: 'stale', problems: ['The dashboard was updated since this page was opened. Reload the page and run Update data again — nothing was published.'] });
  const body = req.body || {};
  if (body.action === 'stage') {
    try { const r = await stageFile(body.file || {}); return res.status(200).json({ ok: true, receipt: signR(r), name: r.name, kind: r.kind, date: r.date, info: r.info }); }
    catch (e) { const st = e instanceof HttpError ? e.status : 502; return res.status(st).json({ error: e.code || 'github', problems: [e.message || String(e)] }); }
  }
  if (body.action !== 'commit') return res.status(400).json({ error: 'bad_request', problems: ['Unknown publish step.'] });
  const note = String(body.note || '').slice(0, 300);
  const ship = Array.isArray(body.ship) ? body.ship.map(String).slice(0, 200) : [];
  const staged = (Array.isArray(body.receipts) ? body.receipts : []).map(readR);
  if (staged.some(x => !x)) return res.status(400).json({ error: 'bad_files', problems: ['An upload expired or was altered — publish again.'] });
  const out = []; const dates = new Set(); let info = {};
  for (const r of staged) { dates.add(r.date); if (r.kind === 'app') info = r.info || {}; for (const p of r.paths) out.push({ path: p, sha: r.sha, kind: r.kind, name: r.name }); }
  if (!out.some(o => o.kind === 'app')) return res.status(400).json({ error: 'bad_files', problems: ['The dashboard data (appdata_<date>.json) is required.'] });
  for (const need of ['units', 'state']) if (!staged.some(r => r.kind === need)) return res.status(400).json({ error: 'bad_files', problems: [need === 'units' ? 'The unit list (units_<date>.b64) is required.' : 'The run state (run_state_<date>.json) is required.'] });
  if (new Set(staged.map(r => r.kind)).size !== staged.length) return res.status(400).json({ error: 'bad_files', problems: ['The same kind of file was added twice.'] });
  if (dates.size > 1) return res.status(400).json({ error: 'bad_files', problems: ['The files are from different refresh dates: ' + [...dates].join(', ')] });
  const date = [...dates][0];
  const meta = { date, data_date: info.data_date || date, kit: info.kit || null, published_at: new Date().toISOString(), published_by: s.name, note, files: [...new Set(out.map(o => o.name))], shipped: [] };
  try {
    const r = await commit(`Update ${date}${note ? ' — ' + note : ''} (${s.name})`, data => {
      const shipped = [];
      for (const it of data.items) {
        if (!ship.includes(it.id) || !['open', 'reopened', 'agreed', 'in_kit'].includes(it.status)) continue;
        it.status = 'live'; it.confirm = null;
        it.shipped = { kit: meta.kit, data_date: meta.data_date, at: meta.published_at, by: { uid: s.uid, name: s.name } };
        (it.log = it.log || []).push({ at: meta.published_at, by: { uid: s.uid, name: s.name }, what: `shipped in kit ${meta.kit || '?'} (data ${meta.data_date}) → live, please check` });
        it.updated = meta.published_at; shipped.push(it.n);
      }
      meta.shipped = shipped;
      const filesOut = out.map(o => ({ path: o.path, sha: o.sha })).concat([{ path: 'data/latest.json', buf: Buffer.from(JSON.stringify(meta, null, 2)) }]);
      return { items: shipped.length ? data : null, files: filesOut, result: meta };
    });
    res.status(200).json({ ok: true, date, commit: r.commit.slice(0, 7), published_at: meta.published_at, shipped: meta.shipped, kit: meta.kit });
  } catch (e) {
    const st = e instanceof HttpError ? e.status : 502;
    res.status(st).json({ error: e.code || 'github', detail: String(e.message || e) });
  }
}
