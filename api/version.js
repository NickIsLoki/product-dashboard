// Which deployment is live. Vercel sets VERCEL_DEPLOYMENT_ID on every deployment (needs "Enable access to
// System Environment Variables", which is on by default). Open pages compare it with the one they loaded.
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ deployment: process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || null });
}
