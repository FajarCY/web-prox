const { verifyKey, InteractionType, InteractionResponseType } = require('discord-interactions');
const bcrypt = require('bcryptjs');

const FIREBASE_DB_URL = process.env.FIREBASE_DB_URL;
const FIREBASE_SECRET = process.env.FIREBASE_SECRET || '';
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const PUBLIC_KEY = process.env.DISCORD_PUBLIC_KEY;

const ADMIN_ROLE_ID = process.env.DISCORD_ADMIN_ROLE_ID || '';   // ID role 'babu'
const MEMBER_ROLE_ID = process.env.DISCORD_MEMBER_ROLE_ID || ''; // ID role 'faction'

function fbUrl(path) {
  const base = FIREBASE_DB_URL.replace(/\/$/, '');
  return FIREBASE_SECRET ? `${base}/${path}.json?auth=${FIREBASE_SECRET}` : `${base}/${path}.json`;
}

async function fbGet(path) {
  const res = await fetch(fbUrl(path));
  return res.json();
}

async function fbPut(path, data) {
  await fetch(fbUrl(path), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
}

async function fbPatch(path, data) {
  await fetch(fbUrl(path), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
}

function detectMemberRole(member) {
  const roles = member?.roles || [];
  if (ADMIN_ROLE_ID && roles.includes(ADMIN_ROLE_ID)) return 'admin';
  if (MEMBER_ROLE_ID && roles.includes(MEMBER_ROLE_ID)) return 'member';
  if (!ADMIN_ROLE_ID && !MEMBER_ROLE_ID) return 'member';
  return null;
}

async function sendAuditLog(discordId, uuid, action, details, colorDec) {
  if (!WEBHOOK_URL) return;
  try {
    await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [{
          title: `🛡️ Audit Log: ${action}`,
          color: colorDec,
          fields: [
            { name: 'Member', value: discordId ? `<@${discordId}> (\`${discordId}\`)` : '-', inline: true },
            { name: 'UUID', value: uuid ? `\`${uuid}\`` : '-', inline: true },
            { name: 'Detail', value: details, inline: false }
          ],
          timestamp: new Date().toISOString()
        }]
      })
    });
  } catch (e) {
    console.error('Webhook error:', e);
  }
}

async function getRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

module.exports.config = { api: { bodyParser: false } };

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('Method Not Allowed');

  if (!PUBLIC_KEY) {
    console.error('DISCORD_PUBLIC_KEY belum diset di Environment Variables!');
    return res.status(500).send('Server misconfigured: missing PUBLIC_KEY');
  }

  const rawBody = await getRawBody(req);
  const signature = req.headers['x-signature-ed25519'];
  const timestamp = req.headers['x-signature-timestamp'];

  const isValid = await verifyKey(rawBody, signature, timestamp, PUBLIC_KEY);
  if (!isValid) return res.status(401).send('Invalid request signature');

  const interaction = JSON.parse(rawBody.toString('utf8'));

  if (interaction.type === InteractionType.PING) {
    return res.status(200).json({ type: InteractionResponseType.PONG });
  }

  const userId = interaction.member?.user?.id || interaction.user?.id;
  const ephemeral = 64;

  // 1. SLASH COMMANDS
  if (interaction.type === InteractionType.APPLICATION_COMMAND) {
    const cmd = interaction.data.name;

    if (cmd === 'setup-pin') {
      const role = detectMemberRole(interaction.member);
      if (!role) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            content: '❌ Kamu harus punya role **babu** (Admin) atau **faction** (Member) untuk mengatur PIN.',
            flags: ephemeral
          }
        });
      }

      return res.status(200).json({
        type: InteractionResponseType.MODAL,
        data: {
          custom_id: 'modal-setup-pin',
          title: 'Setup PIN, Username & Bind UUID',
          components: [
            {
              type: 1,
              components: [{
                type: 4, custom_id: 'nickname', label: 'Username / Nickname Login Web',
                style: 1, placeholder: 'contoh: Steve_PROX', required: true
              }]
            },
            {
              type: 1,
              components: [{
                type: 4, custom_id: 'uuid', label: 'UUID Akun Game',
                style: 1, placeholder: 'contoh: 550e8400-e29b-41d4-a716-446655440000', required: true
              }]
            },
            {
              type: 1,
              components: [{
                type: 4, custom_id: 'pin', label: 'PIN 6 Digit',
                style: 1, min_length: 6, max_length: 6, placeholder: 'Masukkan 6 angka', required: true
              }]
            }
          ]
        }
      });
    }

    if (cmd === 'lock') {
      const data = await fbGet(`member_security/${userId}`);
      if (!data) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: 'Kamu belum mengatur PIN. Pakai `/setup-pin` dulu.', flags: ephemeral }
        });
      }
      await fbPatch(`member_security/${userId}`, { is_locked: true });
      await sendAuditLog(userId, data.game_uuid, 'UUID_LOCK', 'Member mengunci UUID secara manual.', 16776960);
      return res.status(200).json({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { content: '🔒 UUID kamu sekarang **TERKUNCI**. Login akan ditolak sampai kamu `/unlock`.', flags: ephemeral }
      });
    }

    if (cmd === 'unlock') {
      return res.status(200).json({
        type: InteractionResponseType.MODAL,
        data: {
          custom_id: 'modal-unlock',
          title: 'Buka Kunci UUID',
          components: [{
            type: 1,
            components: [{
              type: 4, custom_id: 'pin', label: 'Masukkan PIN 6 Digit',
              style: 1, min_length: 6, max_length: 6, required: true
            }]
          }]
        }
      });
    }

    if (cmd === 'security-status') {
      const data = await fbGet(`member_security/${userId}`);
      if (!data) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: 'Belum ada data keamanan. Jalankan `/setup-pin` terlebih dahulu.', flags: ephemeral }
        });
      }
      const status = data.is_locked ? '🔒 TERKUNCI' : '🔓 TERBUKA';
      const roleLabel = data.role === 'admin' ? 'Admin (babu)' : 'Member (faction)';
      return res.status(200).json({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content:
            `🛡️ **Status Keamanan Akun**\n` +
            `Username: \`${data.nickname || '-'}\`\n` +
            `UUID: \`${data.game_uuid}\`\n` +
            `Role: **${roleLabel}**\n` +
            `Status: **${status}**`,
          flags: ephemeral
        }
      });
    }

    if (cmd === 'list-accounts') {
      const all = await fbGet('member_security');
      if (!all) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: 'Belum ada akun yang terdaftar di database.', flags: ephemeral }
        });
      }
      const entries = Object.entries(all);
      let msg = `📋 **Daftar Akun Terdaftar (${entries.length})**\n`;
      for (const [id, acc] of entries) {
        const icon = acc.is_locked ? '🔒 TERKUNCI' : '🔓 TERBUKA';
        const roleTag = acc.role === 'admin' ? 'ADMIN' : 'MEMBER';
        msg += `• <@${id}> | **${acc.nickname || '-'}** | \`${acc.game_uuid}\` | [${roleTag}] | ${icon}\n`;
      }
      return res.status(200).json({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { content: msg, flags: ephemeral }
      });
    }
  }

  // 2. MODAL SUBMIT
  if (interaction.type === InteractionType.MODAL_SUBMIT) {
    const customId = interaction.data.custom_id;

    if (customId === 'modal-setup-pin') {
      const nickname = interaction.data.components[0].components[0].value.trim();
      const uuid = interaction.data.components[1].components[0].value.trim();
      const pin = interaction.data.components[2].components[0].value.trim();
      const role = detectMemberRole(interaction.member) || 'member';

      if (!/^\d{6}$/.test(pin)) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: 'PIN harus tepat 6 digit angka!', flags: ephemeral }
        });
      }

      const pinHash = await bcrypt.hash(pin, 10);
      await fbPut(`member_security/${userId}`, {
        discord_id: userId,
        nickname: nickname,
        game_uuid: uuid,
        role: role,
        pin_hash: pinHash,
        is_locked: false,
        failed_attempts: 0,
        locked_until: 0
      });

      const roleLabel = role === 'admin' ? 'Admin (babu)' : 'Member (faction)';
      await sendAuditLog(
        userId,
        uuid,
        'SET_PIN',
        `Username: \`${nickname}\` | Role: **${roleLabel}** | PIN berhasil diatur/diperbarui.`,
        16776960
      );
      return res.status(200).json({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content:
            `✅ Akun berhasil disimpan!\n` +
            `• **Username Login Web:** \`${nickname}\`\n` +
            `• **UUID:** \`${uuid}\`\n` +
            `• **Role:** **${roleLabel}**`,
          flags: ephemeral
        }
      });
    }

    if (customId === 'modal-unlock') {
      const pin = interaction.data.components[0].components[0].value.trim();
      const data = await fbGet(`member_security/${userId}`);

      if (!data) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: 'Data belum ditemukan. Jalankan `/setup-pin` dulu.', flags: ephemeral }
        });
      }

      const now = Math.floor(Date.now() / 1000);
      if (data.locked_until && data.locked_until > now) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: '⛔ Terlalu banyak percobaan salah. Tunggu **5 menit** sebelum mencoba lagi.', flags: ephemeral }
        });
      }

      const match = await bcrypt.compare(pin, data.pin_hash);
      if (match) {
        await fbPatch(`member_security/${userId}`, { is_locked: false, failed_attempts: 0, locked_until: 0 });
        await sendAuditLog(userId, data.game_uuid, 'UUID_UNLOCK', 'Verifikasi PIN berhasil, UUID dibuka.', 65280);
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: '🔓 Verifikasi berhasil! UUID kamu sekarang **TERBUKA**.', flags: ephemeral }
        });
      } else {
        const attempts = (data.failed_attempts || 0) + 1;
        const lockedUntil = attempts >= 3 ? now + 300 : 0;
        await fbPatch(`member_security/${userId}`, {
          failed_attempts: attempts >= 3 ? 0 : attempts,
          locked_until: lockedUntil
        });
        await sendAuditLog(userId, data.game_uuid, 'VERIFY_FAIL', 'Percobaan PIN salah saat unlock.', 16711680);
        const msg = lockedUntil > 0
          ? '⛔ Salah PIN 3x! Akun dalam cooldown **5 menit**.'
          : '❌ PIN salah!';
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: msg, flags: ephemeral }
        });
      }
    }
  }

  return res.status(400).send('Unhandled interaction');
};
