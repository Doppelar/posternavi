// 掲示場の写真（GET /api/photo?id=…）。写真の ID は推測できない長さで、知っている人だけが見られる。
import { neon } from "./_neon.js";

const sql = neon(process.env.DATABASE_URL);

export default async function handler(req, res) {
  const id = String(req.query.id || "");
  if (!/^[A-Za-z0-9_-]{16}$/.test(id)) return res.status(400).json({ error: "写真の ID が正しくありません" });
  try {
    const [row] = await sql`SELECT mime, encode(data, 'base64') AS b64 FROM board_photos WHERE id = ${id}`;
    if (!row) return res.status(404).json({ error: "写真が見つかりません" });
    res.setHeader("Content-Type", row.mime);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).send(Buffer.from(row.b64.replace(/\s/g, ""), "base64"));
  } catch {
    return res.status(500).json({ error: "写真を読めませんでした" });
  }
}
