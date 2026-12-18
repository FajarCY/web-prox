const crypto = require('crypto');

const FIREBASE_DB_URL = process.env.FIREBASE_DB_URL;
const FIREBASE_SECRET = process.env.FIREBASE_SECRET || '';
const SESSION_SECRET = process.env.SESSION_SECRET || 'ganti-di-vercel-env';

function fbUrl(path) {
  const base = FIREBASE_DB_URL.replace(/\/$/, '');
  return FIREBASE_SECRET ? `${base}/${path}.json?auth=${FIREBASE_SECRET}` : `${base}/${path}.json`;
}

function getSessionFromCookie(req) {
  const raw = req.headers.cookie || '';
  const match = raw.match(/(?:^|;\s*)prox_session=([^;]+)/);
  if (!match) return null;
  const [data, sig] = match[1].split('.');
  if (!data || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  if (sig !== expected) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

module.exports = async (req, res) => {
  const session = getSessionFromCookie(req);
  if (!session || session.mode !== 'admin') {
    return res.status(401).json({ error: 'Unauthorized: Khusus Admin.' });
  }

  const dbRes = await fetch(fbUrl('member_security'));
  const all = await dbRes.json();
  if (!all) return res.status(200).json([]);

  const list = Object.entries(all).map(([discord_id, acc]) => ({
    discord_id,
    nickname: acc.nickname || '-',
    uuid: acc.game_uuid,
    role: acc.role || 'member',
    locked: !!acc.is_locked
  }));
  return res.status(200).json(list);
};
