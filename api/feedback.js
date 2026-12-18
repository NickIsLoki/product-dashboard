// Changes: flag → agree → ship → check. Stored as feedback/items.json plus screenshots under feedback/img/,
// committed to the site's GitHub repo. Commits that only touch feedback/ don't redeploy the site (vercel.json).
import crypto from 'node:crypto';
import { session, publicUsers } from './_auth.js';
import { configured, listItems, readFile, commit, HttpError } from './_git.js';

const KINDS = ['rule', 'filter', 'action', 'data', 'explain'];
const STATUSES = ['open', 'agreed', 'in_kit', 'live', 'done', 'reopened'];
const WHO = ['Salesforce', 'Data Triage', 'Hubs / warehouse', 'Pricing', 'reLink — us', 'Not sure', ''];
const str = (v, max) => String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max);
const now = () => new Date().toISOString();
const by = s => ({ uid: s.uid, name: s.name });
const IMG_RE = /^feedback\/img\/[a-z0-9-]{8,40}\/\d{1,2}\.jpg$/;
const TAGS = 'feedback/tag_updates.json';   // log of tag-update batches confirmed as sent (under feedback/, so no redeploy)
const SKU_RE = /^Inv-\d{6,10}$/;

function cleanContext(c) {
  c = c && typeof c === 'object' ? c : {};
  const out = {};
  for (const k of ['tab', 'section', 'section_title', 'item', 'sku', 'data_date', 'kit', 'snapshot', 'list']) out[k] = str(c[k], k === 'item' ? 600 : 200);
  out.rule = str(c.rule, 4000);
  out.mark = ['agreed', 'wrong', 'done', 'undone'].includes(c.mark) ? c.mark : '';
  out.run = str(c.run, 200);   // the refresh (snapshot label) a completed task was logged against                        // team-page marks (simplified layout)
  out.rows = (Array.isArray(c.rows) ? c.rows : []).slice(0, 60).map(r => str(r, 160)).filter(Boolean);
  out.skus = (Array.isArray(c.skus) ? c.skus : []).slice(0, 5000).map(r => str(r, 40)).filter(Boolean);   // units at completion time (repeat check)
  out.filters = (Array.isArray(c.filters) ? c.filters : []).slice(0, 10).map(f => ({ table: str(f && f.table, 120), search: str(f && f.search, 200),
    filters: Object.fromEntries(Object.entries((f && f.filters) || {}).slice(0, 8).map(([k, v]) => [str(k, 60), str(v, 200)])) }));
  return out;
}
function decodeImages(list) {
  const imgs = (Array.isArray(list) ? list : []).slice(0, 7);
  if (imgs.length > 6) throw new HttpError(400, 'Up to 6 screenshots per item.', 'too_many');
  return imgs.map((d, i) => {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(d || ''));
    if (!m) throw new HttpError(400, `Screenshot ${i + 1} isn't a JPEG image.`, 'bad_image');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new HttpError(400, `Screenshot ${i + 1} couldn't be read.`, 'bad_image');
    if (buf.length > 1.6e6) throw new HttpError(400, `Screenshot ${i + 1} is too large.`, 'big_image');
    return buf;
  });
}
const find = (data, id) => { const it = data.items.find(i => i.id === id); if (!it) throw new HttpError(404, 'That item no longer exists — someone may have deleted it.', 'not_found'); return it; };
const log = (it, s, what) => { (it.log = it.log || []).push({ at: now(), by: by(s), what }); it.updated = now(); };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const s = session(req);
  if (!s) return res.status(401).json({ error: 'signed_out', message: 'Your sign-in has expired — reload and sign in again.' });
  if (!configured()) return res.status(500).json({ error: 'not_configured', message: 'GitHub isn’t connected: set GITHUB_TOKEN and GITHUB_REPO in Vercel.' });
  try {
    if (req.method === 'GET') {
      const img = req.query && req.query.img;
      if (img) {
        if (!IMG_RE.test(img)) return res.status(400).json({ error: 'bad_path' });
        const f = await readFile(img);
        if (!f) return res.status(404).json({ error: 'not_found' });
        res.setHeader('Content-Type', 'image/jpeg'); res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
        return res.status(200).send(f.buf);
      }
      if (req.query && req.query.tags) {
        const f = await readFile(TAGS);
        let d = { version: 1, batches: [] }; if (f) { try { d = JSON.parse(f.buf.toString('utf8')); } catch { throw new HttpError(500, 'feedback/tag_updates.json is not valid JSON — restore it from GitHub history.', 'corrupt'); } }
        return res.status(200).json({ batches: d.batches || [] });
      }
      const d = await listItems();
      return res.status(200).json({ items: d.items, users: publicUsers(), me: by(s) });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
    if (s.role !== 'member') return res.status(403).json({ error: 'read_only', message: 'This sign-in is read-only.' });
    const b = req.body || {};
    const action = b.action;
    let msg, result;
    if (action === 'create') {
      const kind = KINDS.includes(b.kind) ? b.kind : null;
      const title = str(b.title, 140), body = str(b.body, 6000), when = str(b.when, 400), should = str(b.should, 2000), who = WHO.includes(b.who) ? b.who : '';
      if (!kind) throw new HttpError(400, 'Choose what kind of change this is.', 'bad_kind');
      if (!title) throw new HttpError(400, 'Add a one-line summary.', 'no_title');
      const imgs = decodeImages(b.images);
      if (!body && !should && !when && !imgs.length) throw new HttpError(400, 'Say what happens or what we should do, or add a screenshot.', 'empty');
      const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
      msg = `Change flagged: ${title} (${s.name})`;
      result = await commit(msg, data => {
        const n = data.next || 1;
        const images = imgs.map((_, i) => `feedback/img/${id}/${i + 1}.jpg`);
        const it = { id, n, kind, title, body, when, should, who,
          context: cleanContext(b.context), images, by: by(s), at: now(), updated: now(), status: 'open', decision: '', comments: [], log: [{ at: now(), by: by(s), what: 'flagged it' }], shipped: null, confirm: null };
        data.items.push(it); data.next = n + 1;
        return { items: data, files: imgs.map((buf, i) => ({ path: images[i], buf })), result: it };
      });
    } else if (action === 'comment') {
      const text = str(b.text, 4000); if (!text) throw new HttpError(400, 'Write a comment first.', 'empty');
      result = await commit(`Comment (${s.name})`, data => { const it = find(data, b.id); it.comments = it.comments || [];
        it.comments.push({ id: crypto.randomUUID().slice(0, 8), by: by(s), at: now(), text }); it.updated = now(); return { items: data, result: it }; });
    } else if (action === 'status') {
      const st = b.status; if (!STATUSES.includes(st)) throw new HttpError(400, 'Unknown status.', 'bad_status');
      const decision = str(b.decision, 600);
      result = await commit(`Status change (${s.name})`, data => { const it = find(data, b.id);
        if (st === 'agreed' && !decision && !it.decision) throw new HttpError(400, 'Write the decision in a sentence before marking it Agreed.', 'no_decision');
        const changes = [];
        if (decision !== (it.decision || '') && (decision || b.decision === '')) { it.decision = decision; changes.push(decision ? 'decision: “' + decision + '”' : 'cleared the decision'); }
        if (st !== it.status) { changes.push('status → ' + st); it.status = st; if (st !== 'live' && st !== 'done') it.confirm = null; }
        if (!changes.length) return { result: it };
        log(it, s, changes.join('; ')); return { items: data, result: it }; });
    } else if (action === 'confirm') {
      const note = str(b.note, 2000);
      result = await commit(`Checked live change (${s.name})`, data => { const it = find(data, b.id);
        if (it.status !== 'live') throw new HttpError(409, 'This item isn’t waiting for a check any more — the page will refresh.', 'not_live');
        it.confirm = { by: by(s), at: now(), works: !!b.works, note };
        if (b.works) { it.status = 'done'; log(it, s, 'confirmed it works → done'); }
        else { it.status = 'reopened'; log(it, s, 'still an issue → reopened'); if (note) (it.comments = it.comments || []).push({ id: crypto.randomUUID().slice(0, 8), by: by(s), at: now(), text: 'Still an issue: ' + note }); }
        return { items: data, result: it }; });
    } else if (action === 'tags_sent') {
      const skus = [...new Set((Array.isArray(b.skus) ? b.skus : []).map(x => String(x).trim()))];
      if (!skus.length) throw new HttpError(400, 'No inventory numbers to log.', 'empty');
      if (skus.length > 20000 || skus.some(x => !SKU_RE.test(x))) throw new HttpError(400, 'Those don’t look like inventory numbers (Inv-00…).', 'bad_skus');
      const batch = { id: crypto.randomUUID().replace(/-/g, '').slice(0, 12), at: now(), by: by(s), data_date: str(b.data_date, 10), published_at: str(b.published_at, 40), source: str(b.source, 80), count: skus.length, skus };
      result = await commit(`Tag updates sent: ${skus.length} (${s.name})`, async (_items, head) => {
        const f = await readFile(TAGS, head); let d = { version: 1, batches: [] };
        if (f) { try { d = JSON.parse(f.buf.toString('utf8')); } catch { throw new HttpError(500, 'feedback/tag_updates.json is not valid JSON — restore it from GitHub history.', 'corrupt'); } }
        d.batches = (d.batches || []).concat([batch]);
        return { files: [{ path: TAGS, buf: Buffer.from(JSON.stringify(d)) }], result: { id: batch.id, count: batch.count, at: batch.at } };
      });
      return res.status(200).json({ ok: true, batch: result.result });
    } else if (action === 'delete') {
      result = await commit(`Deleted a change (${s.name})`, data => { const it = find(data, b.id);
        data.items = data.items.filter(i => i.id !== it.id);
        return { items: data, files: (it.images || []).filter(p => IMG_RE.test(p)).map(p => ({ path: p, buf: null })), result: { id: it.id } }; });
    } else throw new HttpError(400, 'Unknown action.', 'bad_action');
    const d = await listItems().catch(() => null);
    return res.status(200).json({ ok: true, item: result.result, items: (result.items || d || { items: [] }).items });
  } catch (e) {
    const st = e instanceof HttpError ? e.status : 500;
    return res.status(st >= 400 && st < 600 ? st : 500).json({ error: e.code || 'error', message: e.message || String(e) });
  }
}
