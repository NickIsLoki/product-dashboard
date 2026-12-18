// Local stand-in for Vercel (middleware + /api functions + static files with cleanUrls) and for GitHub
// (refs, commits, trees, blobs, contents API with ETags). A commit that changes anything outside feedback/
// "redeploys" (copies the tree into the served folder), mirroring vercel.json's ignoreCommand.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { pathToFileURL } from 'node:url';
const SITE = process.argv[2], DEPLOY = process.argv[3], PORT = +process.argv[4] || 8787, GHPORT = PORT + 1;
const LOG = []; const log = (...a) => { LOG.push(a.join(' ')); };
// ---------------- fake GitHub ----------------
const blobs = new Map(), trees = new Map(), commits = new Map(); let head = null; let deploys = 0, skipped = 0;
const sha = b => crypto.createHash('sha1').update(b).digest('hex');
function putBlob(buf) { const s = sha(Buffer.concat([Buffer.from('blob'), buf])); blobs.set(s, buf); return s; }
function putTree(map) { const s = sha(Buffer.from('tree' + JSON.stringify([...map].sort()))); trees.set(s, new Map(map)); return s; }
function walk(dir, base = '') { const out = []; for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f), r = base ? base + '/' + f : f; if (fs.statSync(p).isDirectory()) out.push(...walk(p, r)); else out.push([r, p]); } return out; }
{ const m = new Map(); for (const [r, p] of walk(DEPLOY)) m.set(r, putBlob(fs.readFileSync(p))); const t = putTree(m); head = sha(Buffer.from('c0' + t)); commits.set(head, { tree: t, parents: [], message: 'init' }); }
function deploy(oldTree, newTree) {
  const a = trees.get(oldTree), b = trees.get(newTree); const changed = new Set([...a.keys(), ...b.keys()].filter(k => a.get(k) !== b.get(k)));
  const outside = [...changed].filter(k => !k.startsWith('feedback/'));
  if (!outside.length) { skipped++; log('deploy skipped (feedback only)'); return; }
  deploys++; for (const k of changed) { const p = path.join(DEPLOY, k); if (b.has(k)) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, blobs.get(b.get(k))); } else if (fs.existsSync(p)) fs.rmSync(p); }
  log('deployed', outside.length, 'files');
}
const GH = { delay: 15, failNextPatch: 0, calls: 0, patchConflicts: 0 };
function ghHandler(req, res, body) {
  GH.calls++;
  const u = new URL(req.url, 'http://x'); const m = u.pathname.match(/^\/repos\/o\/r(\/.*)$/); const send = (st, j, h) => { res.writeHead(st, { 'content-type': 'application/json', ...(h || {}) }); res.end(j === undefined ? '' : JSON.stringify(j)); };
  if (req.headers.authorization !== 'Bearer test-token') return send(401, { message: 'Bad credentials' });
  if (!m) return send(404, { message: 'Not Found' }); const p = m[1];
  if (req.method === 'GET' && p === '/git/ref/heads/main') return send(200, { object: { sha: head } });
  let mm;
  if (req.method === 'GET' && (mm = p.match(/^\/git\/commits\/(\w+)$/))) { const c = commits.get(mm[1]); return c ? send(200, { sha: mm[1], tree: { sha: c.tree } }) : send(404, { message: 'nf' }); }
  if (req.method === 'POST' && p === '/git/blobs') { const j = JSON.parse(body); return send(201, { sha: putBlob(Buffer.from(j.content, j.encoding === 'base64' ? 'base64' : 'utf8')) }); }
  if (req.method === 'GET' && (mm = p.match(/^\/git\/blobs\/(\w+)$/))) { const b = blobs.get(mm[1]); return b ? send(200, { sha: mm[1], content: b.toString('base64'), encoding: 'base64', size: b.length }) : send(404, { message: 'nf' }); }
  if (req.method === 'POST' && p === '/git/trees') { const j = JSON.parse(body); const base = new Map(trees.get(j.base_tree) || []); for (const e of j.tree) { if (e.sha === null) base.delete(e.path); else { if (!blobs.has(e.sha)) return send(422, { message: 'bad blob' }); base.set(e.path, e.sha); } } return send(201, { sha: putTree(base) }); }
  if (req.method === 'POST' && p === '/git/commits') { const j = JSON.parse(body); const s = sha(Buffer.from(j.tree + j.parents.join() + j.message + Math.random())); commits.set(s, { tree: j.tree, parents: j.parents, message: j.message }); return send(201, { sha: s }); }
  if (req.method === 'PATCH' && p === '/git/refs/heads/main') { const j = JSON.parse(body); const c = commits.get(j.sha);
    if (GH.failNextPatch > 0) { GH.failNextPatch--; GH.patchConflicts++; return send(422, { message: 'Update is not a fast forward (forced by test)' }); }
    if (!c || c.parents[0] !== head) { GH.patchConflicts++; return send(422, { message: 'Update is not a fast forward' }); }
    const old = commits.get(head).tree; head = j.sha; log('commit', c.message); deploy(old, c.tree); return send(200, { object: { sha: head } }); }
  if (req.method === 'GET' && (mm = p.match(/^\/contents\/(.+)$/))) { const fp = decodeURIComponent(mm[1]); const ref = u.searchParams.get('ref') || 'main'; const cs = ref === 'main' ? head : ref; const c = commits.get(cs); if (!c) return send(404, { message: 'No commit' });
    const bs = trees.get(c.tree).get(fp); if (!bs) return send(404, { message: 'Not Found' }); const b = blobs.get(bs); const etag = '"' + bs + '"';
    if (req.headers['if-none-match'] === etag) return send(304, undefined, { etag });
    const big = b.length > 1e6; return send(200, { sha: bs, size: b.length, encoding: big ? 'none' : 'base64', content: big ? '' : b.toString('base64') }, { etag }); }
  if (req.method === 'GET' && p === '/__state') return send(200, { head, deploys, skipped, calls: GH.calls, patchConflicts: GH.patchConflicts, files: [...trees.get(commits.get(head).tree).keys()], log: LOG.slice(-60),
    items: (() => { const s = trees.get(commits.get(head).tree).get('feedback/items.json'); return s ? JSON.parse(blobs.get(s)) : null; })(), commits: commits.size });
  if (req.method === 'POST' && p === '/__ctl') { Object.assign(GH, JSON.parse(body)); return send(200, GH); }
  if (req.method === 'POST' && p === '/__env') { Object.assign(process.env, JSON.parse(body)); return send(200, { ok: 1 }); }
  return send(404, { message: 'Not Found: ' + p });
}
http.createServer((req, res) => { let b = []; req.on('data', c => b.push(c)); req.on('end', () => setTimeout(() => ghHandler(req, res, Buffer.concat(b).toString()), Math.random() * GH.delay)); }).listen(GHPORT);
// ---------------- Vercel emulator ----------------
Object.assign(process.env, { GITHUB_API: `http://127.0.0.1:${GHPORT}`, GITHUB_REPO: 'o/r', GITHUB_TOKEN: 'test-token', GITHUB_BRANCH: 'main' });
const mw = (await import(pathToFileURL(path.join(SITE, 'middleware.js')))).default;
const apis = {}; for (const f of fs.readdirSync(path.join(SITE, 'api'))) if (!f.startsWith('_')) apis[f.replace(/\.js$/, '')] = (await import(pathToFileURL(path.join(SITE, 'api', f)))).default;
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.jpg': 'image/jpeg', '.js': 'text/javascript' };
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c); const raw = Buffer.concat(chunks);
  const url = new URL(req.url, `http://${req.headers.host || "localhost:" + PORT}`);
  try {
    const matcher = /^\/(?!login|api\/login|api\/logout|favicon).*/;
    if (matcher.test(url.pathname)) {
      const r = await mw(new Request(url, { method: req.method, headers: req.headers }));
      if (!r) { res.writeHead(500); res.end('middleware returned nothing (Vercel needs next())'); return; }
      if (r.headers.get('x-middleware-next') !== '1') { res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); return; }
    }
    const am = url.pathname.match(/^\/api\/([\w-]+)$/);
    if (am) {
      const h = apis[am[1]]; if (!h) { res.writeHead(404); res.end('no fn'); return; }
      if (raw.length > 4.5e6) { res.writeHead(413, { 'content-type': 'text/plain' }); res.end('FUNCTION_PAYLOAD_TOO_LARGE'); return; }
      let body = null; if (raw.length && /json/.test(req.headers['content-type'] || '')) { try { body = JSON.parse(raw.toString()); } catch { res.writeHead(400); res.end('bad json'); return; } }
      const R = { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, setHeader(k, v) { this.headers[k] = v; }, json(j) { this.headers['content-type'] = 'application/json'; this.end(JSON.stringify(j)); return this; },
        send(b) { this.end(b); return this; }, writeHead(c, h) { this.statusCode = c; Object.assign(this.headers, h || {}); }, end(b) { res.writeHead(this.statusCode, this.headers); res.end(b); } };
      await h({ method: req.method, headers: req.headers, query: Object.fromEntries(url.searchParams), body }, R); return;
    }
    let p = url.pathname === '/' ? '/index.html' : url.pathname; if (!path.extname(p)) p += '.html';
    const fp = path.join(DEPLOY, p); if (!fp.startsWith(DEPLOY) || !fs.existsSync(fp)) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(fp)] || 'application/octet-stream', 'cache-control': 'no-cache' }); res.end(fs.readFileSync(fp));
  } catch (e) { res.writeHead(500); res.end('emulator error: ' + e.stack); }
}).listen(PORT, () => console.log('ready', PORT, GHPORT));
