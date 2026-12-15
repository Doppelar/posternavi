// 進捗の共有のサーバー（Vercel Functions + Neon）。
//   GET  /api/room?id=…[&lite=1]   ルート・貼った記録（lite は貼った記録と更新時刻だけ）。
//                                  管理用の鍵（x-admin-key）が合えば担当者名も返す。
//   POST /api/room { action: "create", name, snapshot }            → { id, adminKey }
//   POST /api/room { action: "done", id, number, on, team }        貼った・貼っていない
//   POST /api/room { action: "members", id, adminKey, members }    担当者名（管理用）
//   POST /api/room { action: "snapshot", id, adminKey, snapshot }  ルートを差し替える（管理用。貼った記録は残す）
// 共有の ID を知っている人は、ルートを見て貼った記録をつけられる（リンクを渡した人だけが使う前提）。
// 担当者名は、管理用の鍵を知っている人だけが見たり変えたりできる。
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { ID_RE, KEY_RE, LIMITS, boardNumbers, cleanMembers, snapshotProblem } from "../js/share.js";

const sql = neon(process.env.DATABASE_URL);
const token = (n) => randomBytes(n).toString("base64url").slice(0, Math.ceil((n * 4) / 3));
const hash = (s) => createHash("sha256").update(s).digest("hex");
const keyOk = (row, key) => {
  if (!key || !KEY_RE.test(key)) return false;
  const a = Buffer.from(hash(key)), b = Buffer.from(row.admin_hash);
  return a.length === b.length && timingSafeEqual(a, b);
};
const send = (res, status, body) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(body);
};

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > LIMITS.snapshotBytes + 10_000) throw Object.assign(new Error("大きすぎます"), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function progressOf(id) {
  const rows = await sql`SELECT number, done_at, team FROM progress WHERE room_id = ${id}`;
  const done = {}, by = {};
  for (const r of rows) { done[r.number] = new Date(r.done_at).getTime(); if (r.team != null) by[r.number] = r.team; }
  return { done, by };
}

async function getRoom(req, res) {
  const id = String(req.query.id || "");
  if (!ID_RE.test(id)) return send(res, 400, { error: "共有の ID が正しくありません" });
  const [row] = req.query.lite
    ? await sql`SELECT admin_hash, name, members, updated_at, NULL AS snapshot FROM rooms WHERE id = ${id}`
    : await sql`SELECT admin_hash, name, members, updated_at, snapshot FROM rooms WHERE id = ${id}`;
  if (!row) return send(res, 404, { error: "共有が見つかりません" });
  const admin = keyOk(row, req.headers["x-admin-key"]);
  const { done, by } = await progressOf(id);
  send(res, 200, {
    id, name: row.name, updatedAt: new Date(row.updated_at).getTime(), done, by, admin,
    ...(row.snapshot ? { snapshot: row.snapshot } : {}),
    ...(admin ? { members: row.members } : {}),
  });
}

async function postRoom(req, res) {
  const body = await readBody(req);
  const { action } = body;
  if (action === "create") {
    const problem = snapshotProblem(body.snapshot);
    if (problem) return send(res, 400, { error: problem });
    if (JSON.stringify(body.snapshot).length > LIMITS.snapshotBytes) return send(res, 413, { error: "ルートが大きすぎます" });
    const id = token(12), adminKey = token(24);
    const name = String(body.name || "ポスター貼り").trim().slice(0, LIMITS.name) || "ポスター貼り";
    await sql`INSERT INTO rooms (id, admin_hash, name, snapshot) VALUES (${id}, ${hash(adminKey)}, ${name}, ${JSON.stringify(body.snapshot)}::jsonb)`;
    return send(res, 200, { id, adminKey });
  }
  const id = String(body.id || "");
  if (!ID_RE.test(id)) return send(res, 400, { error: "共有の ID が正しくありません" });
  const [row] = await sql`SELECT admin_hash, snapshot FROM rooms WHERE id = ${id}`;
  if (!row) return send(res, 404, { error: "共有が見つかりません" });

  if (action === "done") {
    const number = String(body.number ?? "");
    if (!boardNumbers(row.snapshot).has(number)) return send(res, 400, { error: "その番号の掲示場はありません" });
    const team = Number.isInteger(body.team) && body.team >= 0 && body.team < LIMITS.teams ? body.team : null;
    if (body.on) await sql`INSERT INTO progress (room_id, number, team) VALUES (${id}, ${number}, ${team}) ON CONFLICT (room_id, number) DO NOTHING`;
    else await sql`DELETE FROM progress WHERE room_id = ${id} AND number = ${number}`;
    const { done, by } = await progressOf(id);
    return send(res, 200, { done, by });
  }
  if (!keyOk(row, body.adminKey)) return send(res, 403, { error: "管理用のリンクで開いてください" });
  if (action === "members") {
    const members = cleanMembers(body.members, row.snapshot.plan.routes.length);
    await sql`UPDATE rooms SET members = ${JSON.stringify(members)}::jsonb WHERE id = ${id}`;
    return send(res, 200, { members });
  }
  if (action === "snapshot") {
    const problem = snapshotProblem(body.snapshot);
    if (problem) return send(res, 400, { error: problem });
    if (JSON.stringify(body.snapshot).length > LIMITS.snapshotBytes) return send(res, 413, { error: "ルートが大きすぎます" });
    await sql`UPDATE rooms SET snapshot = ${JSON.stringify(body.snapshot)}::jsonb, updated_at = now() WHERE id = ${id}`;
    return send(res, 200, { ok: true });
  }
  return send(res, 400, { error: "わからない操作です" });
}

export default async function handler(req, res) {
  try {
    if (req.method === "GET") return await getRoom(req, res);
    if (req.method === "POST") return await postRoom(req, res);
    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "GET か POST で呼んでください" });
  } catch (err) {
    return send(res, err.status || 500, { error: err.status ? err.message : "サーバーでうまく処理できませんでした" });
  }
}
