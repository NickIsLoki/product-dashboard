import { session } from './_auth.js';
export default function handler(req, res) {
  const s = session(req);
  res.setHeader('Cache-Control', 'no-store');
  if (!s) return res.status(401).json({ error: 'signed_out' });
  res.json({ uid: s.uid, name: s.name, role: s.role, files: [
    { href: '/files/Product_Dashboard.xlsx', label: 'Workbook (.xlsx)' } ] });
}
