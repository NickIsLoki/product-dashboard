// Sign-in gate for every page, data file and workbook on the site.
// Runs on Vercel before anything is served. No database: a signed cookie proves the password was entered.
export const config = { matcher: '/((?!login|api/login|api/logout|favicon|logo).*)' };

const enc = new TextEncoder();
function b64u(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export async function verifyToken(token, secret) {
  if (!token || !secret) return null;
  const [p, s] = token.split('.'); if (!p || !s) return null;
  try {
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    if (!(await crypto.subtle.verify('HMAC', key, b64u(s), enc.encode(p)))) return null;
    const data = JSON.parse(new TextDecoder().decode(b64u(p)));
    return data && data.exp > Date.now() && (data.role === 'member' || data.role === 'viewer') ? data : null;
  } catch { return null; }
}

// Same response Vercel's next() helper returns: tells the platform to carry on to the page or function.
const next = () => new Response(null, { headers: { 'x-middleware-next': '1' } });

export default async function middleware(request) {
  const url = new URL(request.url);
  const secret = process.env.AUTH_SECRET;
  if (!secret) return new Response('Site not configured: set AUTH_SECRET in Vercel.', { status: 500 });
  const raw = (request.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith('rl_auth='));
  const session = await verifyToken(raw && raw.slice(8), secret);
  const membersOnly = /^\/api\/publish\/?$/.test(url.pathname);
  if (session && session.role === 'member') {       // a member removed from USERS loses access at once
    let ok = false; try { ok = JSON.parse(process.env.USERS || '[]').some(u => u && String(u.id).toLowerCase() === session.uid); } catch {}
    if (ok) return next();
  } else if (session && session.role === 'viewer' && !membersOnly && process.env.VIEWER_PASSWORD) return next();
  if (url.pathname.startsWith('/api/'))
    return new Response(JSON.stringify({ error: session ? 'members_only' : 'signed_out' }), { status: session ? 403 : 401, headers: { 'content-type': 'application/json' } });
  const to = new URL('/login', url);
  to.searchParams.set('next', url.pathname);
  if (session && membersOnly) to.searchParams.set('admin', '1');
  return Response.redirect(to, 302);
}
