import crypto from 'node:crypto';
export const COOKIE = 'rl_auth';
export const DAYS = 30;
// USERS (Vercel env var) = JSON list, e.g. [{"id":"nick","name":"Nick Livingston","password":"…"}, …]
export function users() {
  try { const u = JSON.parse(process.env.USERS || '[]'); return Array.isArray(u) ? u.filter(x => x && x.id && x.name && x.password) : []; }
  catch { return null; }   // malformed JSON -> null so callers can say "not configured"
}
export function publicUsers() { return (users() || []).map(u => ({ uid: String(u.id).toLowerCase(), name: u.name })); }
export function sign(payload, secret) {
  const p = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + DAYS * 864e5 })).toString('base64url');
  return p + '.' + crypto.createHmac('sha256', secret).update(p).digest('base64url');
}
export function session(req) {
  const secret = process.env.AUTH_SECRET; if (!secret) return null;
  const raw = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (!raw) return null;
  const [p, s] = raw.slice(COOKIE.length + 1).split('.'); if (!p || !s) return null;
  const good = crypto.createHmac('sha256', secret).update(p).digest();
  const got = Buffer.from(s, 'base64url');
  if (got.length !== good.length || !crypto.timingSafeEqual(got, good)) return null;
  try {
    const d = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (!(d.exp > Date.now()) || !['member', 'viewer'].includes(d.role)) return null;
    if (d.role === 'member') {             // a member removed from USERS loses access at once
      const u = (users() || []).find(x => String(x.id).toLowerCase() === d.uid);
      if (!u) return null; d.name = u.name;
    }
    return d;
  } catch { return null; }
}
export function same(a, b) {
  const x = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const y = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(x, y);
}
