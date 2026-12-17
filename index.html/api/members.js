const FIREBASE_DB_URL = process.env.FIREBASE_DB_URL;
const FIREBASE_SECRET = process.env.FIREBASE_SECRET || '';

function fbUrl(path) {
  const base = FIREBASE_DB_URL.replace(/\/$/, '');
  return FIREBASE_SECRET ? `${base}/${path}.json?auth=${FIREBASE_SECRET}` : `${base}/${path}.json`;
}

module.exports = async (req, res) => {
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
