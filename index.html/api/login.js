const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const FIREBASE_DB_URL = process.env.FIREBASE_DB_URL;
const FIREBASE_SECRET = process.env.FIREBASE_SECRET || '';
const ADMIN_PIN = process.env.ADMIN_PIN;
const SESSION_SECRET = process.env.SESSION_SECRET || 'ganti-di-vercel-env';

function fbUrl(path) {
  const base = FIREBASE_DB_URL.replace(/\/$/, '');
  return FIREBASE_SECRET ? `${base}/${path}.json?auth=${FIREBASE_SECRET}` : `${base}/${path}.json`;
}

// Membuat token sesi yang ditandatangani HMAC-SHA256 (tidak bisa dipalsukan)
function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function setSessionCookie(res, token, remember) {
  const maxAge = remember ? 60 * 60 * 24 * 30 : 60 * 60 * 12; // 30 hari atau 12 jam
  res.setHeader('Set-Cookie', [
    `prox_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`
  ]);
}

module.exports = async (req, res) => {
  // Logout: hapus cookie
  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', [
      `prox_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`
    ]);
    return res.status(200).json({ ok: true });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { uuid = '', pin = '', remember = true } = req.body || {};
  const enteredUuid = String(uuid).trim();
  const enteredPin = String(pin).trim();

  // 1. Cek login Admin (dari Environment Variable Vercel)
  if (ADMIN_PIN && enteredPin === ADMIN_PIN) {
    const user = {
      ok: true,
      mode: 'admin',
      name: enteredUuid || 'Admin',
      exp: Date.now() + (remember ? 30 : 0.5) * 86400000
    };
    setSessionCookie(res, signToken(user), remember);
    return res.status(200).json(user);
  }

  // 2. Cek login Member ke Firebase di sisi SERVER
  if (!enteredUuid || !/^\d{6}$/.test(enteredPin)) {
    return res.status(400).json({ ok: false, error: 'UUID/Nickname atau format PIN tidak valid.' });
  }

  try {
    const dbRes = await fetch(fbUrl('member_security'));
    const data = await dbRes.json();
    if (!data) {
      return res.status(404).json({ ok: false, error: 'Database member belum tersedia.' });
    }

    const target = enteredUuid.toLowerCase();
    let matchedKey = null;
    let matchedAcc = null;

    for (const [key, acc] of Object.entries(data)) {
      if (!acc) continue;
      const accUuid = String(acc.game_uuid || '').trim().toLowerCase();
      const accNick = String(acc.nickname || '').trim().toLowerCase();
      if (key.toLowerCase() === target || accUuid === target || (accNick && accNick === target)) {
        matchedKey = key;
        matchedAcc = acc;
        break;
      }
    }

    if (!matchedAcc) {
      return res.status(404).json({ ok: false, error: 'UUID / Nickname tidak ditemukan.' });
    }

    if (matchedAcc.is_locked) {
      return res.status(403).json({ ok: false, error: 'Akun sedang TERKUNCI. Gunakan /unlock di Discord.' });
    }

    const hash = String(matchedAcc.pin_hash || '');
    const isMatch = hash ? bcrypt.compareSync(enteredPin, hash) : false;

    if (!isMatch) {
      return res.status(401).json({ ok: false, error: 'PIN 6 digit salah!' });
    }

    const user = {
      ok: true,
      mode: matchedAcc.role === 'admin' ? 'admin' : 'member',
      discord_id: matchedKey,
      name: matchedAcc.nickname || matchedAcc.game_uuid || enteredUuid,
      exp: Date.now() + (remember ? 30 : 0.5) * 86400000
    };
    setSessionCookie(res, signToken(user), remember);
    return res.status(200).json(user);
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'Gagal terhubung ke server database.' });
  }
};
