// api/prox.js - Vercel Serverless API Proxy untuk PROX HUB
export default async function handler(req, res) {
  // CORS (opsional jika web dashboard juga memanggil endpoint ini)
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

    // 2. GET Economy Data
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
      const list = Object.entries(data).map(([code, val]) => ({
        roomCode: code,
        updatedAt: val?.updatedAt || 0,
        lastActor: val?.lastActor || "-",
      }));
      return res.status(200).json(list);
    }

    // 4. GET member_security (untuk verifikasi PIN di server Vercel nanti bisa diperketat lagi)
    if (req.method === "POST" && action === "auth") {
      const { ign, uuid } = req.body || {};
      const r = await fetch(fbUrl("member_security"));
      const data = await r.json();
      if (!data || typeof data !== "object") {
        return res.status(404).json({ ok: false, error: "Node member_security kosong." });
      }
      // Cari member yang cocok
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

    // 5. PATCH bind UUID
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

    // 6. PATCH Boss Timer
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

    // 7. PUT Economy + Room Economy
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

    // 8. POST Audit Log
    if (req.method === "POST" && action === "audit") {
      const entry = req.body?.entry;
      if (!entry) return res.status(400).json({ ok: false });
      const r = await fetch(fbUrl("audit_logs"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
      });
      return res.status(r.status).json({ ok: r.ok });
    }

    // 9. POST Discord Webhook Embed
    if (req.method === "POST" && action === "discord") {
      if (!DISCORD_WEBHOOK) {
        return res.status(500).json({ ok: false, error: "DISCORD_WEBHOOK_URL belum diset di Vercel." });
      }
      const { embed } = req.body || {};
      if (!embed) return res.status(400).json({ ok: false });
      const r = await fetch(DISCORD_WEBHOOK, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "PROX HUB Kasir", embeds: [embed] }),
      });
      return res.status(r.status).json({ ok: r.ok });
    }

    return res.status(400).json({ ok: false, error: "Action tidak dikenali." });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
