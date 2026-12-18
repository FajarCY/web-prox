// api/prox.js - Vercel Serverless API Proxy untuk PROX HUB
module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();

  const FIREBASE_URL = (process.env.FIREBASE_DB_URL || "").replace(/\/+$/, "");
  const FIREBASE_SECRET = process.env.FIREBASE_SECRET || process.env.FIREBASE_DB_SECRET || "";
  const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK_URL || "";

  if (!FIREBASE_URL) {
    return res.status(500).json({ ok: false, error: "FIREBASE_DB_URL belum diset di Vercel." });
  }

  const fbUrl = (path) => {
    const auth = FIREBASE_SECRET ? `?auth=${encodeURIComponent(FIREBASE_SECRET)}` : "";
    return `${FIREBASE_URL}/${path}.json${auth}`;
  };

  try {
    const action = req.query.action || (req.body && req.body.action);

    // 1. GET Room Data
    if (req.method === "GET" && action === "room") {
      const roomCode = encodeURIComponent(String(req.query.roomCode || "PROX-MAIN"));
      const r = await fetch(fbUrl(`dungeon_rooms/${roomCode}`));
      const data = await r.json();
      return res.status(r.status).json(data || {});
    }

    // 2. GET Economy Data (Resmi Guild)
    if (req.method === "GET" && action === "economy") {
      const r = await fetch(fbUrl("economy"));
      const data = await r.json();
      return res.status(r.status).json(data || {});
    }

    // 3. GET List Active Rooms (Admin Only check di mod/web)
    if (req.method === "GET" && action === "rooms") {
      const r = await fetch(fbUrl("dungeon_rooms"));
      const data = await r.json();
      if (!data || typeof data !== "object") return res.status(200).json([]);
      const list = Object.entries(data)
        .map(([code, val]) => ({
          roomCode: code,
          updatedAt: val?.updatedAt || 0,
          lastActor: val?.lastActor || "-",
        }))
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return res.status(200).json(list);
    }

    // 4. GET Regulasi Pribadi 1 Member
    if (req.method === "GET" && action === "user_reg") {
      const ign = String(req.query.ign || "").trim().toLowerCase();
      if (!ign) return res.status(400).json({ ok: false, error: "IGN wajib diisi." });
      const r = await fetch(fbUrl(`user_regulations/${encodeURIComponent(ign)}`));
      const data = await r.json();
      return res.status(r.status).json(data || {});
    }

    // 5. GET Semua Regulasi Pribadi Member (Panel Monitor Admin)
    if (req.method === "GET" && action === "all_user_regs") {
      const r = await fetch(fbUrl("user_regulations"));
      const data = await r.json();
      return res.status(r.status).json(data || {});
    }

    // 6. PUT/Save Regulasi Pribadi Member
    if (req.method === "POST" && action === "user_reg_save") {
      const { ign, items, updatedBy } = req.body || {};
      const key = String(ign || "").trim().toLowerCase();
      if (!key || !Array.isArray(items)) {
        return res.status(400).json({ ok: false, error: "IGN atau items tidak valid." });
      }
      const payload = {
        ign: ign,
        updatedAt: Date.now(),
        updatedBy: updatedBy || ign,
        items: items,
      };
      const r = await fetch(fbUrl(`user_regulations/${encodeURIComponent(key)}`), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      return res.status(r.status).json({ ok: r.ok, updatedAt: payload.updatedAt });
    }

    // 7. POST Auth member_security
    if (req.method === "POST" && action === "auth") {
      const { ign, uuid } = req.body || {};
      const r = await fetch(fbUrl("member_security"));
      const data = await r.json();
      if (!data || typeof data !== "object") {
        return res.status(404).json({ ok: false, error: "Node member_security kosong." });
      }
      let matchedKey = null;
      let candidate = null;
      for (const [key, obj] of Object.entries(data)) {
        if (!obj || typeof obj !== "object") continue;
        const nick = (obj.nickname || "").toLowerCase();
        const gameUuid = (obj.game_uuid || "").toLowerCase();
        if (
          key.toLowerCase() === String(ign || "").toLowerCase() ||
          nick === String(ign || "").toLowerCase() ||
          (gameUuid && gameUuid === String(uuid || "").toLowerCase())
        ) {
          matchedKey = key;
          candidate = obj;
          break;
        }
      }
      if (!candidate) {
        return res.status(404).json({ ok: false, error: "Akun tidak ditemukan di member_security!" });
      }
      return res.status(200).json({ ok: true, key: matchedKey, account: candidate });
    }

    // 8. PATCH bind UUID
    if (req.method === "POST" && action === "bind_uuid") {
      const { memberKey, uuid } = req.body || {};
      if (!memberKey || !uuid) return res.status(400).json({ ok: false });
      const r = await fetch(fbUrl(`member_security/${encodeURIComponent(memberKey)}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ game_uuid: uuid }),
      });
      return res.status(r.status).json({ ok: r.ok });
    }

    // 9. PATCH Boss Timer
    if (req.method === "POST" && action === "boss_timer") {
      const { roomCode, bossKey, killedAt, spawnAt, updatedBy } = req.body || {};
      if (!roomCode || !bossKey) return res.status(400).json({ ok: false });
      const patchBody = {
        roomCode,
        updatedAt: killedAt,
        lastActor: updatedBy,
        [`bosses/${bossKey}`]: { killedAt, spawnAt, updatedBy },
      };
      const r = await fetch(fbUrl(`dungeon_rooms/${encodeURIComponent(roomCode)}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patchBody),
      });
      return res.status(r.status).json({ ok: r.ok });
    }

    // 10. PUT Economy + Room Economy
    if (req.method === "POST" && action === "economy_push") {
      const { roomCode, payload } = req.body || {};
      if (!payload) return res.status(400).json({ ok: false });
      const rEco = await fetch(fbUrl("economy"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (roomCode) {
        await fetch(fbUrl(`dungeon_rooms/${encodeURIComponent(roomCode)}`), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomCode,
            economy: payload,
            orders: payload.orders || null,
            bomOrders: payload.bomOrders || null,
          }),
        });
      }
      return res.status(rEco.status).json({ ok: rEco.ok });
    }

    // 11. POST Audit Log
    if (req.method === "POST" && action === "audit") {
      const entry = req.body?.entry;
      if (!entry) return res.status(400).json({ ok: false });
      const r = await fetch(fbUrl("audit_logs"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
      });

      const auditWebhook = process.env.DISCORD_AUDIT_WEBHOOK_URL || DISCORD_WEBHOOK;
      if (auditWebhook) {
        await fetch(auditWebhook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: "PROX HUB Audit",
            embeds: [{
              title: `🛡️ Audit Log: ${entry.action || "EVENT"}`,
              color: 3447003,
              fields: [
                { name: "Actor", value: entry.actor || "-", inline: true },
                { name: "UUID", value: entry.uuid ? `\`${entry.uuid}\`` : "-", inline: true },
                { name: "Detail", value: String(entry.detail || "-").slice(0, 1000), inline: false }
              ],
              timestamp: new Date(entry.timestamp || Date.now()).toISOString()
            }]
          })
        }).catch(() => {});
      }

      return res.status(r.status).json({ ok: r.ok });
    }

    // 12. POST Discord Webhook Embed
    if (req.method === "POST" && action === "discord") {
      if (!DISCORD_WEBHOOK) {
        return res.status(500).json({ ok: false, error: "DISCORD_WEBHOOK_URL belum diset di Vercel." });
      }
      const { embed, embeds, content } = req.body || {};
      const finalEmbeds = Array.isArray(embeds) ? embeds : embed ? [embed] : null;
      if (!finalEmbeds && !content) {
        return res.status(400).json({ ok: false, error: "Payload kosong." });
      }
      const r = await fetch(DISCORD_WEBHOOK, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "PROX HUB Kasir",
          ...(content ? { content } : {}),
          ...(finalEmbeds ? { embeds: finalEmbeds } : {}),
        }),
      });
      return res.status(r.status).json({ ok: r.ok });
    }

    return res.status(400).json({ ok: false, error: "Action tidak dikenali." });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
};
