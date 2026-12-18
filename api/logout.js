import { COOKIE } from './_auth.js';
export default function handler(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  res.writeHead(302, { Location: '/login' }); res.end();
}
