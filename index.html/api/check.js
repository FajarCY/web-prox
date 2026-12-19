const FIREBASE_DB_URL = process.env.FIREBASE_DB_URL;
const FIREBASE_SECRET = process.env.FIREBASE_SECRET || '';
const WEBHOOK_URL = process.env.DISCORD_AUDIT_WEBHOOK_URL || process.env.DISCORD_WEBHOOK_URL;

function fbUrl(path) {
  const base = FIREBASE_DB_URL.replace(/\/$/, '');
  return FIREBASE_SECRET ? `${base}/${path}.json?auth=${FIREBASE_SECRET}` : `${base}/${path}.json`;
}

module.exports = async (req, res) => {
  const uuid = (req.query.uuid || '').trim();
  if (!uuid) return res.status(400).json({ error: 'uuid required' });

  const dbRes = await fetch(fbUrl('member_security'));
  const all = await dbRes.json();

  if (!all) return res.status(404).json({ registered: false, locked: false });

  const found = Object.values(all).find(acc => acc.game_uuid === uuid);
  if (!found) return res.status(404).json({ registered: false, locked: false });

  if (found.is_locked && WEBHOOK_URL) {
    await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'PROX HUB Audit',
        embeds: [{
          title: '🛡️ Audit Log: BLOCKED_LOGIN',
          color: 16711680,
          fields: [
            { name: 'UUID', value: `\`${uuid}\``, inline: true },
            { name: 'Detail', value: 'Percobaan akses ke UUID yang sedang terkunci!', inline: false }
          ],
          timestamp: new Date().toISOString()
        }]
      })
    });
  }

  return res.status(200).json({ registered: true, locked: !!found.is_locked });
};
