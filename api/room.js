// 進捗の共有のサーバー（Vercel Functions + Neon）。
//   GET  /api/room?id=…[&lite=1]   ルート・貼った記録（lite は貼った記録と更新時刻だけ）。
//                                  管理用の鍵（x-admin-key）が合えば担当者名も返す。
//   POST /api/room { action: "create", name, snapshot }            → { id, adminKey }
//   POST /api/room { action: "done", id, number, on, team }        貼った・貼っていない
//   POST /api/room { action: "mark", id, number, status, note, team }  見つからない（理由つき）・保留・取り消し（status null）
//   POST /api/room { action: "members", id, adminKey, members }    担当者名（管理用。班 → [リーダー, メンバー, ...]）
//   POST /api/room { action: "snapshot", id, adminKey, snapshot }  ルートを差し替える（管理用。貼った記録は残す）
//   POST /api/room { action: "start", id, team }                     班が出発した（かかった時間の記録の始まり）
//   POST /api/room { action: "note", id, number, team, conditions, difficulty(1〜5), note, photos: [{ mime, data(base64) }] }
//                                                                    あとから入れる記録（写真・周りの状況・かかった時間）
//   POST /api/room { action: "deleteNote", id, noteId }              この共有で入れた記録を消す
//   POST /api/room { action: "history", places, room }               場所ごとの記録と、前回までのかかった時間（共有の ID なしで読める）
// 共有の ID を知っている人は、ルートを見て貼った記録をつけられる（リンクを渡した人だけが使う前提）。
// 担当者名は、管理用の鍵を知っている人だけが見たり変えたりできる（班の名前に使うリーダー＝1人目の名前だけは、班員にも見せる）。
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { neon } from "./_neon.js";
import { ID_RE, KEY_RE, LIMITS, MARKS, boardNumbers, cleanMembers, cleanNote, cleanNoteInput, intervalSec, leadersOf, placeKey, PHOTO_LIMITS, snapshotProblem } from "../js/share.js";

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
    if (size > LIMITS.snapshotBytes + 1_000_000) throw Object.assign(new Error("大きすぎます"), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

/** 貼った記録（done・by）と、見つからない・保留の報告（marks: 番号 → { status, note, at, team }）。 */
async function progressOf(id) {
  const rows = await sql`SELECT number, done_at, team, status, note, interval_sec FROM progress WHERE room_id = ${id}`;
  const done = {}, by = {}, marks = {}, took = {};
  for (const r of rows) {
    const at = new Date(r.done_at).getTime();
    if (r.status === "done") {
      done[r.number] = at;
      if (r.team != null) by[r.number] = r.team;
      if (r.interval_sec != null) took[r.number] = r.interval_sec;
    }
    else marks[r.number] = { status: r.status, note: r.note || "", at, team: r.team };
  }
  return { done, by, marks, took };
}

/** 班の前の記録（貼った・報告）か出発の時刻（ms）。 */
async function lastActivity(id, team, starts) {
  if (team == null) return null;
  const [r] = await sql`SELECT max(done_at) AS m FROM progress WHERE room_id = ${id} AND team = ${team}`;
  const last = r?.m ? new Date(r.m).getTime() : 0;
  return Math.max(last, Number(starts?.[team]) || 0) || null;
}

/** 班の出発の時刻を記録する（まだなければ）。 */
async function markStart(id, team, starts, at = Date.now()) {
  if (team == null || starts?.[team]) return starts || {};
  const next = { ...(starts || {}), [team]: at };
  await sql`UPDATE rooms SET starts = starts || ${JSON.stringify({ [team]: at })}::jsonb WHERE id = ${id} AND NOT (starts ? ${String(team)})`;
  return next;
}

/** 場所ごとの記録（新しい順に5件・写真の ID つき）と、前回までのかかった時間（この共有のものは除く）。 */
async function historyOf(places, roomId) {
  const out = {};
  if (!places.length) return out;
  const times = await sql`SELECT place, avg(interval_sec)::int AS avg, count(*)::int AS n FROM progress
    WHERE place = ANY(${places}::text[]) AND interval_sec IS NOT NULL AND status = 'done' AND room_id <> ${roomId || ""} GROUP BY place`;
  for (const t of times) out[t.place] = { avgSec: t.avg, n: t.n, notes: [] };
  const notes = await sql`SELECT n.id, n.place, n.number, n.team, n.conditions, n.difficulty, n.note, n.created_at, n.room_id,
      coalesce((SELECT json_agg(p.id ORDER BY p.created_at) FROM board_photos p WHERE p.note_id = n.id), '[]') AS photos
    FROM (SELECT *, row_number() OVER (PARTITION BY place ORDER BY created_at DESC) AS k FROM board_notes WHERE place = ANY(${places}::text[])) n
    WHERE n.k <= 5 ORDER BY n.created_at DESC`;
  for (const n of notes) {
    (out[n.place] ??= { avgSec: null, n: 0, notes: [] }).notes.push({
      id: Number(n.id), number: n.number, team: n.team, conditions: n.conditions, difficulty: n.difficulty, note: n.note || "",
      at: new Date(n.created_at).getTime(), photos: n.photos, here: !!roomId && n.room_id === roomId,
    });
  }
  return out;
}

async function getRoom(req, res) {
  const id = String(req.query.id || "");
  if (!ID_RE.test(id)) return send(res, 400, { error: "共有の ID が正しくありません" });
  const [row] = req.query.lite
    ? await sql`SELECT admin_hash, name, members, starts, updated_at, NULL AS snapshot FROM rooms WHERE id = ${id}`
    : await sql`SELECT admin_hash, name, members, starts, updated_at, snapshot FROM rooms WHERE id = ${id}`;
  if (!row) return send(res, 404, { error: "共有が見つかりません" });
  const admin = keyOk(row, req.headers["x-admin-key"]);
  const { done, by, marks, took } = await progressOf(id);
  const starts = row.starts;
  send(res, 200, {
    starts: starts || {}, took,
    id, name: row.name, updatedAt: new Date(row.updated_at).getTime(), done, by, marks, admin,
    leaders: leadersOf(row.members), // 班の名前に使うリーダーの名前（全員に見せる）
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
  if (action === "history") {
    const places = (Array.isArray(body.places) ? body.places : []).map(String).filter((p) => /^-?\d+\.\d{4},-?\d+\.\d{4}$/.test(p)).slice(0, LIMITS.boards);
    return send(res, 200, { history: await historyOf(places, ID_RE.test(String(body.room || "")) ? String(body.room) : null) });
  }
  const id = String(body.id || "");
  if (!ID_RE.test(id)) return send(res, 400, { error: "共有の ID が正しくありません" });
  const [row] = await sql`SELECT admin_hash, snapshot, starts FROM rooms WHERE id = ${id}`;
  if (!row) return send(res, 404, { error: "共有が見つかりません" });

  const team = Number.isInteger(body.team) && body.team >= 0 && body.team < LIMITS.teams ? body.team : null;
  if (action === "start") {
    if (team == null) return send(res, 400, { error: "班がわかりません" });
    return send(res, 200, { starts: await markStart(id, team, row.starts) });
  }
  const board = action === "deleteNote" ? null : row.snapshot.list.boards.find((b) => b.number === String(body.number ?? ""));
  if (action === "note") {
    if (!board) return send(res, 400, { error: "その番号の掲示場はありません" });
    const input = cleanNoteInput(body);
    const photos = Array.isArray(body.photos) ? body.photos : [];
    if (photos.length > PHOTO_LIMITS.perNote) return send(res, 400, { error: `写真は${PHOTO_LIMITS.perNote}枚までです` });
    for (const ph of photos) {
      if (!PHOTO_LIMITS.mimes.includes(ph?.mime) || typeof ph.data !== "string" || !/^[A-Za-z0-9+/=]+$/.test(ph.data)) return send(res, 400, { error: "写真が読めません" });
      if (ph.data.length * 0.75 > PHOTO_LIMITS.bytes) return send(res, 413, { error: "写真が大きすぎます" });
    }
    if (!input.conditions.length && input.difficulty == null && !input.note && !photos.length) return send(res, 400, { error: "記録する内容がありません" });
    const [n] = await sql`INSERT INTO board_notes (room_id, place, number, team, conditions, difficulty, note)
      VALUES (${id}, ${placeKey(board)}, ${board.number}, ${team}, ${JSON.stringify(input.conditions)}::jsonb, ${input.difficulty}, ${input.note || null}) RETURNING id`;
    for (const ph of photos) {
      await sql`INSERT INTO board_photos (id, note_id, place, mime, data) VALUES (${token(12)}, ${n.id}, ${placeKey(board)}, ${ph.mime}, decode(${ph.data}, 'base64'))`;
    }
    return send(res, 200, { noteId: Number(n.id) });
  }
  if (action === "deleteNote") {
    const noteId = Number(body.noteId);
    if (!Number.isInteger(noteId)) return send(res, 400, { error: "記録がわかりません" });
    const del = await sql`DELETE FROM board_notes WHERE id = ${noteId} AND room_id = ${id} RETURNING id`;
    if (!del.length) return send(res, 404, { error: "この共有で入れた記録だけ消せます" });
    return send(res, 200, { ok: true });
  }
  if (action === "done" || action === "mark") {
    const number = String(body.number ?? "");
    if (!board) return send(res, 400, { error: "その番号の掲示場はありません" });
    const place = placeKey(board);
    if (action === "done") {
      // 貼った: 報告があっても上書きする / 取り消し: 貼った記録だけ消す
      // かかった時間: 同じ班の前の記録（または出発）から。出発を押していなければ、ここを出発にする
      const now = Date.now();
      const prev = body.on ? await lastActivity(id, team, row.starts) : null;
      if (body.on && !prev) await markStart(id, team, row.starts, now);
      const took = intervalSec(prev, now);
      if (body.on) await sql`INSERT INTO progress (room_id, number, team, status, note, place, interval_sec) VALUES (${id}, ${number}, ${team}, 'done', NULL, ${place}, ${took})
        ON CONFLICT (room_id, number) DO UPDATE SET status = 'done', note = NULL, done_at = now(), team = EXCLUDED.team, place = EXCLUDED.place, interval_sec = EXCLUDED.interval_sec WHERE progress.status <> 'done'`;
      else await sql`DELETE FROM progress WHERE room_id = ${id} AND number = ${number} AND status = 'done'`;
    } else {
      const status = body.status == null ? null : String(body.status);
      if (status !== null && !MARKS[status]) return send(res, 400, { error: "報告の種類が正しくありません" });
      // 報告は、貼った記録を上書きしない（先に貼った人がいれば、そちらが正しい）
      if (status) await sql`INSERT INTO progress (room_id, number, team, status, note, place) VALUES (${id}, ${number}, ${team}, ${status}, ${cleanNote(body.note) || null}, ${place})
        ON CONFLICT (room_id, number) DO UPDATE SET status = EXCLUDED.status, note = EXCLUDED.note, done_at = now(), team = EXCLUDED.team WHERE progress.status <> 'done'`;
      else await sql`DELETE FROM progress WHERE room_id = ${id} AND number = ${number} AND status <> 'done'`;
    }
    const starts = (await sql`SELECT starts FROM rooms WHERE id = ${id}`)[0]?.starts || {};
    return send(res, 200, { ...(await progressOf(id)), starts });
  }
  if (!keyOk(row, body.adminKey)) return send(res, 403, { error: "管理用のリンクで開いてください" });
  if (action === "members") {
    const members = cleanMembers(body.members, row.snapshot.plan.routes.length);
    await sql`UPDATE rooms SET members = ${JSON.stringify(members)}::jsonb WHERE id = ${id}`;
    return send(res, 200, { members, leaders: leadersOf(members) });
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
