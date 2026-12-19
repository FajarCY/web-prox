const { verifyKey, InteractionType, InteractionResponseType } = require('discord-interactions');
const bcrypt = require('bcryptjs');

const FIREBASE_DB_URL = process.env.FIREBASE_DB_URL;
const FIREBASE_SECRET = process.env.FIREBASE_SECRET || '';
const WEBHOOK_URL = process.env.DISCORD_AUDIT_WEBHOOK_URL || process.env.DISCORD_WEBHOOK_URL;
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

function isAdmin(member) {
  return detectMemberRole(member) === 'admin';
}

function fmtMoney(num) {
  const n = Number(num || 0);
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function fmtTime(ts) {
  if (!ts) return '-';
  return `<t:${Math.floor(ts / 1000)}:R>`;
}

async function sendAuditLog(discordId, uuid, action, details, colorDec) {
  if (!WEBHOOK_URL) return;
  try {
    await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'PROX HUB Audit',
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


function slug(s) {
  return String(s || '').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function toTitleCase(s) {
  return s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
}

const NAME_ALIASES = {
  gold: 'Gold Ingot',
  iron: 'Iron Ingot',
  copper: 'Copper Ingot',
  'chopper ingot': 'Copper Ingot',
  'gun powder': 'Gunpowder',
  'wooden bark': 'Wood Bark',
  'packing sapi': 'Packing Daging Sapi'
};

function parseFlexiblePrice(raw) {
  const s = String(raw || '').trim();
  if (s.includes(',') && s.includes('.')) {
    return parseFloat(s.replace(/\./g, '').replace(',', '.'));
  }
  if (s.includes(',')) {
    return parseFloat(s.replace(',', '.'));
  }
  return parseFloat(s);
}

function parseProxMaterialText(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const items = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('|')) continue;

    // Hapus emoji shortcode & emoji/simbol non-huruf di awal baris (support tanpa spasi mis. 🎟️Egg)
    const cleaned = line
      .replace(/<a?:\w+:\d+>/g, '')
      .replace(/:\w+:/g, '')
      .replace(/^[^\p{L}\p{N}]+/gu, '')
      .trim();

    // Match: Nama Item : V$5.00/each (support /each opsional)
    const match = cleaned.match(/^(.+?)\s*:\s*V\$\s*([\d.,]+)(?:\s*\/\s*each)?\s*$/i);
    if (!match) continue;

    const rawName = match[1].replace(/\s+/g, ' ').trim();
    const buyPrice = parseFlexiblePrice(match[2]);
    if (!rawName || !Number.isFinite(buyPrice)) continue;

    const key = rawName.toLowerCase();
    const finalName = NAME_ALIASES[key] || toTitleCase(rawName);
    items.push({ id: 'px_' + slug(finalName), name: finalName, buyPrice });
  }
  return items;
}

function parseBursaText(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  let currentTier = null;
  const items = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/(?:^|\s)LOW\s*[—–-]/i.test(line)) { currentTier = 'LOW'; continue; }
    if (/(?:^|\s)MEDIUM\s*[—–-]/i.test(line)) { currentTier = 'MEDIUM'; continue; }
    if (/(?:^|\s)HIGH\s*[—–-]/i.test(line)) { currentTier = 'HIGH'; continue; }
    if (!currentTier || /^\(.*\)$/.test(line)) continue;

    const cleaned = line
      .replace(/<a?:\w+:\d+>/g, '')
      .replace(/:\w+:/g, '')
      .replace(/^[^\p{L}\p{N}]+/gu, '')
      .trim();

    const match = cleaned.match(/^(.+?)\s*[—–-]\s*V\$\s*([\d.,]+)\s*$/i);
    if (!match) continue;

    const rawName = match[1].replace(/\s+/g, ' ').trim();
    const price = parseFloat(match[2].replace(/\./g, '').replace(',', '.'));
    if (!rawName || !Number.isFinite(price)) continue;

    const key = rawName.toLowerCase();
    const finalName = NAME_ALIASES[key] || toTitleCase(rawName);
    items.push({ id: slug(finalName), name: finalName, tier: currentTier, price });
  }
  return items;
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
    const options = interaction.data.options || [];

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

    // --- BARU: /rooms (Admin Only) ---
    if (cmd === 'rooms') {
      if (!isAdmin(interaction.member)) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: '❌ Command `/rooms` hanya untuk **Admin (babu)**.', flags: ephemeral }
        });
      }
      const data = await fbGet('dungeon_rooms');
      if (!data || typeof data !== 'object') {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: 'Belum ada Room Code aktif.', flags: ephemeral }
        });
      }
      const list = Object.entries(data)
        .map(([code, val]) => ({
          code,
          updatedAt: val?.updatedAt || 0,
          lastActor: val?.lastActor || '-'
        }))
        .sort((a, b) => b.updatedAt - a.updatedAt);

      let msg = `🏠 **Room Code Aktif (${list.length})**\n`;
      for (const r of list.slice(0, 20)) {
        msg += `• \`${r.code}\` — Actor: **${r.lastActor}** (${fmtTime(r.updatedAt)})\n`;
      }
      return res.status(200).json({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { content: msg, flags: ephemeral }
      });
    }

    // --- BARU: /regulasi [ign] ---
    if (cmd === 'regulasi') {
      const targetOpt = options.find(o => o.name === 'ign')?.value?.trim();

      if (targetOpt && targetOpt.toLowerCase() === 'all') {
        if (!isAdmin(interaction.member)) {
          return res.status(200).json({
            type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
            data: { content: '❌ Opsi `all` hanya untuk **Admin (babu)**.', flags: ephemeral }
          });
        }
        const allRegs = await fbGet('user_regulations');
        if (!allRegs || typeof allRegs !== 'object') {
          return res.status(200).json({
            type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
            data: { content: 'Belum ada member yang menyimpan regulasi pribadi.', flags: ephemeral }
          });
        }
        const entries = Object.entries(allRegs);
        let msg = `📒 **Daftar Regulasi Pribadi Member (${entries.length})**\n`;
        for (const [key, val] of entries.slice(0, 25)) {
          const count = Array.isArray(val?.items) ? val.items.length : 0;
          msg += `• **${val?.ign || key}** — ${count} item (${fmtTime(val?.updatedAt)})\n`;
        }
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: msg, flags: ephemeral }
        });
      }

      let ignKey = (targetOpt || '').toLowerCase();
      if (!ignKey) {
        const sec = await fbGet(`member_security/${userId}`);
        ignKey = (sec?.nickname || '').trim().toLowerCase();
      }
      if (!ignKey) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: 'Isi parameter `ign` atau jalankan `/setup-pin` dulu.', flags: ephemeral }
        });
      }

      const reg = await fbGet(`user_regulations/${encodeURIComponent(ignKey)}`);
      const items = Array.isArray(reg?.items) ? reg.items : [];
      if (items.length === 0) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `Regulasi pribadi untuk \`${targetOpt || ignKey}\` masih kosong / tidak ditemukan.`, flags: ephemeral }
        });
      }

      let msg = `📒 **Regulasi Pribadi: ${reg.ign || ignKey}** (${items.length} item)\n`;
      for (const it of items.slice(0, 20)) {
        msg += `• **${it.name || '-'}** | Beli: V$${fmtMoney(it.buyPrice)} | Jual: V$${fmtMoney(it.sellPrice)}\n`;
      }
      if (items.length > 20) msg += `...dan ${items.length - 20} item lainnya.`;
      return res.status(200).json({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { content: msg, flags: ephemeral }
      });
    }

    // --- /bursa (ringkasan & auto-parse update) ---
    if (cmd === 'bursa') {
      const mode = options.find(o => o.name === 'aksi')?.value;

      if (mode === 'update') {
        if (!isAdmin(interaction.member)) {
          return res.status(200).json({
            type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
            data: { content: '❌ Update bursa hanya untuk **Admin (babu)**.', flags: ephemeral }
          });
        }
        return res.status(200).json({
          type: InteractionResponseType.MODAL,
          data: {
            custom_id: 'modal-bursa-update',
            title: 'Update Bursa Harga Guild',
            components: [{
              type: 1,
              components: [{
                type: 4,
                custom_id: 'bursa_text',
                label: 'Tempel daftar harga Bursa Guild di sini',
                style: 2,
                required: true,
                placeholder: ':green_circle: LOW — SANGAT DIBUTUHKAN\n:mountain: GUNPOWDER — V$2,2'
              }]
            }]
          }
        });
      }

      const eco = await fbGet('economy');
      if (!eco || typeof eco !== 'object') {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: 'Data bursa belum tersedia di database.', flags: ephemeral }
        });
      }
      const ethArr = Array.isArray(eco.ethariaItems) ? eco.ethariaItems : [];
      const proxArr = Array.isArray(eco.proxItems) ? eco.proxItems : [];
      const low = ethArr.filter(i => i.tier === 'LOW').length;
      const med = ethArr.filter(i => i.tier === 'MEDIUM').length;
      const high = ethArr.filter(i => i.tier === 'HIGH').length;
      const msg =
        `📊 **Ringkasan Bursa PROX HUB**\n` +
        `• Etharia Guild: **${ethArr.length}** item (LOW: ${low}, MED: ${med}, HIGH: ${high})\n` +
        `• PROX Regulasi: **${proxArr.length}** item\n` +
        `• Update terakhir oleh: \`${eco.updatedBy || '-'}\` (${fmtTime(eco.updatedAt)})`;
      return res.status(200).json({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { content: msg, flags: ephemeral }
      });
    }
  }

  // 2. MODAL SUBMIT
  if (interaction.type === InteractionType.MODAL_SUBMIT) {
    const customId = interaction.data.custom_id;

    if (customId === 'modal-bursa-update') {
      if (!isAdmin(interaction.member)) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: '❌ Hanya **Admin (babu)** yang bisa update bursa.', flags: ephemeral }
        });
      }
      const rawText = interaction.data.components[0].components[0].value;
      const now = Date.now();
      const actor = interaction.member?.user?.username || 'DiscordBot';

      // Auto-deteksi: format PROX Material Price List (`Nama : V$5.00/each`)
      const isProxList = /MATERIAL\s+PRICE\s+LIST|\/each/i.test(rawText) && !/(?:^|\s)LOW\s*[—–-]/im.test(rawText);
      if (isProxList) {
        const parsedProx = parseProxMaterialText(rawText);
        if (parsedProx.length === 0) {
          return res.status(200).json({
            type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
            data: { content: '❌ Tidak ada item PROX yang terbaca. Pastikan formatnya `Nama : V$5.00/each`.', flags: ephemeral }
          });
        }

        const eco = (await fbGet('economy')) || {};
        const existing = Array.isArray(eco.proxItems) ? eco.proxItems.map(it => ({ ...it })) : [];
        let updatedCount = 0;
        let addedCount = 0;

        for (const pItem of parsedProx) {
          const idx = existing.findIndex(e =>
            (e.name || '').trim().toLowerCase() === pItem.name.toLowerCase() ||
            (e.id || '').trim().toLowerCase() === pItem.id.toLowerCase()
          );
          if (idx >= 0) {
            existing[idx].buyPrice = pItem.buyPrice;
            updatedCount++;
          } else {
            existing.push({
              id: pItem.id,
              category: 'Komoditas Dungeon',
              name: pItem.name,
              buyPrice: pItem.buyPrice,
              sellPrice: pItem.buyPrice
            });
            addedCount++;
          }
        }

        await fbPatch('economy', {
          proxItems: existing,
          updatedAt: now,
          updatedBy: actor
        });

        await sendAuditLog(userId, '-', 'PROX_PRICE_UPDATE', `Update ${updatedCount} item, tambah ${addedCount} item baru (Total: ${existing.length}).`, 3066993);

        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            content: `✅ Harga beli **PROX Regulasi** diperbarui!\n• Diupdate: **${updatedCount}** item (harga jual & kategori tetap aman)\n• Item baru: **${addedCount}** item\n• Total sekarang: **${existing.length}** item`,
            flags: ephemeral
          }
        });
      }

      // Format Etharia Bursa Harga Guild (`NAMA — V$2,2`)
      const parsed = parseBursaText(rawText);
      if (parsed.length === 0) {
        return res.status(200).json({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: '❌ Tidak ada komoditas yang terbaca. Gunakan format Etharia (`NAMA — V$harga`) atau PROX (`Nama : V$harga/each`).', flags: ephemeral }
        });
      }

      await fbPatch('economy', {
        ethariaItems: parsed,
        updatedAt: now,
        updatedBy: actor
      });

      const low = parsed.filter(i => i.tier === 'LOW').length;
      const med = parsed.filter(i => i.tier === 'MEDIUM').length;
      const high = parsed.filter(i => i.tier === 'HIGH').length;
      await sendAuditLog(userId, '-', 'BURSA_UPDATE', `Update ${parsed.length} item (LOW: ${low}, MED: ${med}, HIGH: ${high}).`, 3066993);

      return res.status(200).json({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: `✅ Bursa **Etharia Guild** berhasil diperbarui (**${parsed.length}** item): LOW **${low}**, MEDIUM **${med}**, HIGH **${high}**.`,
          flags: ephemeral
        }
      });
    }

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
