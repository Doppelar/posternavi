// 進捗の共有（班員と管理者が、同じルート・貼った記録・担当者名を見る）で、サーバーと画面の両方が使う決まり。
// サーバーやブラウザに依存しない部分だけを置く（テストしやすいように）。

export const LIMITS = {
  snapshotBytes: 3_000_000, // 共有するルート（一覧・順番・地図の線）の大きさの上限
  name: 60, // 共有の名前の文字数
  member: 40, // 担当者名の文字数
  teams: 20,
  boards: 2000,
};

/** 共有の ID（リンクに入る）と管理用の鍵の形。 */
export const ID_RE = /^[A-Za-z0-9_-]{16}$/;
export const KEY_RE = /^[A-Za-z0-9_-]{32}$/;

/** 共有するルートの中身を確かめ、問題があれば理由を返す（なければ null）。 */
export function snapshotProblem(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return "共有するルートがありません";
  const boards = snapshot.list?.boards;
  if (!Array.isArray(boards) || !boards.length) return "掲示場の一覧がありません";
  if (boards.length > LIMITS.boards) return "掲示場が多すぎます";
  const numbers = new Set();
  for (const b of boards) {
    if (typeof b?.number !== "string" || !b.number || b.number.length > 40) return "掲示場の番号が読めません";
    if (!Number.isFinite(b.lat) || !Number.isFinite(b.lon)) return "掲示場の位置が読めません";
    numbers.add(b.number);
  }
  const routes = snapshot.plan?.routes;
  if (!Array.isArray(routes) || !routes.length || routes.length > LIMITS.teams) return "ルートがありません";
  for (const r of routes) {
    if (!Array.isArray(r?.numbers) || r.numbers.some((n) => !numbers.has(n))) return "ルートに一覧にない掲示場があります";
  }
  return null;
}

/** 共有するルートに入っている掲示場の番号。貼った記録は、この番号だけ受け付ける。 */
export const boardNumbers = (snapshot) => new Set((snapshot?.list?.boards || []).map((b) => b.number));

/** 担当者名の入力を、保存する形（{ "0": "名前", ... }、空は消す）にそろえる。 */
export function cleanMembers(input, teams) {
  const out = {};
  if (!input || typeof input !== "object") return out;
  for (const [k, v] of Object.entries(input)) {
    const i = Number(k);
    if (!Number.isInteger(i) || i < 0 || i >= Math.min(teams, LIMITS.teams)) continue;
    const name = String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, LIMITS.member);
    if (name) out[i] = name;
  }
  return out;
}

/** 班ごとの進み具合（貼った数・全体の数・最後に貼った時刻）。done は 番号 → 時刻（ms）。 */
export function teamProgress(plan, done) {
  return plan.routes.map((r) => {
    const times = r.numbers.map((n) => done[n]).filter(Boolean);
    return { done: times.length, total: r.numbers.length, last: times.length ? Math.max(...times) : null };
  });
}

/** 共有のリンク。管理用の鍵があれば、管理用のリンクにする（鍵は # の後ろに置き、サーバーへは送られない）。 */
export function shareUrl(base, id, adminKey = null) {
  const u = new URL(base);
  u.search = "";
  u.hash = adminKey ? `r=${id}&k=${adminKey}` : `r=${id}`;
  return u.toString();
}

/** リンクの # の後ろから、共有の ID と管理用の鍵を読む。 */
export function parseShareHash(hash) {
  const p = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const id = p.get("r"), key = p.get("k");
  if (!id || !ID_RE.test(id)) return null;
  return { id, adminKey: key && KEY_RE.test(key) ? key : null };
}
