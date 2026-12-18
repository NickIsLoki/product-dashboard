// GitHub as the database: every change is one commit. Writes re-read the latest commit and retry if someone
// else committed in between, so two people saving at the same moment never overwrite each other.
export const ITEMS = 'feedback/items.json';
const env = () => ({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPO, branch: process.env.GITHUB_BRANCH || 'main',
                     api: (process.env.GITHUB_API || 'https://api.github.com').replace(/\/+$/, '') });
export function configured() { const e = env(); return !!(e.token && e.repo); }
export class HttpError extends Error { constructor(status, message, code) { super(message); this.status = status; this.code = code || 'error'; } }
export async function gh(path, body, method, opts) {
  opts = opts || {};
  const e = env();
  const r = await fetch(`${e.api}/repos/${e.repo}${path}`, { method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: `Bearer ${e.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json', 'User-Agent': 'relink-product-dashboard', ...(opts.headers || {}) },
    body: body ? JSON.stringify(body) : undefined });
  if (r.status === 304) return { notModified: true };
  if (!r.ok) { const t = (await r.text()).slice(0, 300); throw new HttpError(r.status, `GitHub ${r.status} on ${path.split('?')[0]}: ${t}`, 'github'); }
  const j = await r.json(); if (opts.wantEtag) j.__etag = r.headers.get('etag'); return j;
}
const enc = p => p.split('/').map(encodeURIComponent).join('/');
export async function readFile(path, ref) {      // -> { buf, sha } or null when the file doesn't exist
  try {
    const j = await gh(`/contents/${enc(path)}?ref=${encodeURIComponent(ref || env().branch)}`);
    if (j.content && j.encoding === 'base64') return { buf: Buffer.from(j.content, 'base64'), sha: j.sha };
    const b = await gh(`/git/blobs/${j.sha}`);   // files over 1 MB come back without content
    return { buf: Buffer.from(b.content, 'base64'), sha: j.sha };
  } catch (e) { if (e.status === 404) return null; throw e; }
}
export const EMPTY = () => ({ version: 1, next: 1, items: [] });
export async function readItems(ref) {
  const f = await readFile(ITEMS, ref);
  if (!f) return EMPTY();
  try { const d = JSON.parse(f.buf.toString('utf8')); if (!Array.isArray(d.items)) throw 0; d.next = d.next || (Math.max(0, ...d.items.map(i => i.n || 0)) + 1); return d; }
  catch { throw new HttpError(500, 'feedback/items.json in the repo is not valid JSON — fix or restore it from GitHub history.', 'corrupt'); }
}
let cache = { etag: null, data: null };
export async function listItems() {               // cheap polling: conditional request, 304s don't use the rate limit
  const e = env();
  try {
    const j = await gh(`/contents/${enc(ITEMS)}?ref=${encodeURIComponent(e.branch)}`, null, 'GET', { wantEtag: true, headers: cache.etag && cache.data ? { 'If-None-Match': cache.etag } : {} });
    if (j.notModified && cache.data) return cache.data;
    let buf = j.content && j.encoding === 'base64' ? Buffer.from(j.content, 'base64') : Buffer.from((await gh(`/git/blobs/${j.sha}`)).content, 'base64');
    const d = JSON.parse(buf.toString('utf8')); cache = { etag: j.__etag || null, data: d }; return d;
  } catch (x) { if (x.status === 404) return EMPTY(); if (x instanceof SyntaxError) throw new HttpError(500, 'feedback/items.json in the repo is not valid JSON.', 'corrupt'); throw x; }
}
export function remember(data) { cache = { etag: null, data }; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
// mutate(items, headSha) -> { items?, files?: [{path, buf|null}], result } ; files with buf:null are deleted
export async function commit(message, mutate) {
  const e = env();
  for (let attempt = 0; attempt < 6; attempt++) {
    const ref = await gh(`/git/ref/heads/${encodeURIComponent(e.branch)}`);
    const head = ref.object.sha;
    const parent = await gh(`/git/commits/${head}`);
    const items = await readItems(head);
    const out = await mutate(items, head);        // may throw HttpError for bad requests
    const tree = [];
    for (const f of out.files || []) {
      if (f.buf === null) { tree.push({ path: f.path, mode: '100644', type: 'blob', sha: null }); continue; }
      if (f.sha) { tree.push({ path: f.path, mode: '100644', type: 'blob', sha: f.sha }); continue; }
      const blob = await gh('/git/blobs', { content: f.buf.toString('base64'), encoding: 'base64' });
      tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    if (out.items) {
      const blob = await gh('/git/blobs', { content: Buffer.from(JSON.stringify(out.items, null, 1)).toString('base64'), encoding: 'base64' });
      tree.push({ path: ITEMS, mode: '100644', type: 'blob', sha: blob.sha });
    }
    if (!tree.length) return { ...out, commit: null };
    const t = await gh('/git/trees', { base_tree: parent.tree.sha, tree });
    const c = await gh('/git/commits', { message, tree: t.sha, parents: [head] });
    try { await gh(`/git/refs/heads/${encodeURIComponent(e.branch)}`, { sha: c.sha, force: false }, 'PATCH'); }
    catch (x) { if (x.status === 422 || x.status === 409) { await sleep(120 * (attempt + 1) + Math.random() * 250); continue; } throw x; }
    if (out.items) remember(out.items);
    return { ...out, commit: c.sha };
  }
  throw new HttpError(503, 'Several people saved at once — please try again in a moment.', 'busy');
}
