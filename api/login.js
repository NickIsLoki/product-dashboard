import { sign, same, users, COOKIE, DAYS } from './_auth.js';
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const { AUTH_SECRET, VIEWER_PASSWORD } = process.env;
  const list = users();
  if (!AUTH_SECRET || list === null || !list.length) return res.status(500).json({ error: 'not_configured' });
  const body = req.body || {};
  const name = String(body.user || '').trim().toLowerCase();
  const pw = String(body.password || '');
  let payload = null;
  const u = list.find(x => String(x.id).toLowerCase() === name || String(x.name).toLowerCase() === name || String(x.name).toLowerCase().split(' ')[0] === name);
  if (u && same(pw, u.password)) payload = { uid: String(u.id).toLowerCase(), name: u.name, role: 'member' };
  else if (!name && VIEWER_PASSWORD && same(pw, VIEWER_PASSWORD)) payload = { uid: 'viewer', name: 'Viewer', role: 'viewer' };
  if (!payload) { await new Promise(r => setTimeout(r, 900)); return res.status(401).json({ error: 'wrong_password' }); }
  res.setHeader('Set-Cookie', `${COOKIE}=${sign(payload, AUTH_SECRET)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAYS * 86400}`);
  res.status(200).json({ name: payload.name, role: payload.role });
}
