// 進捗の共有（班員と管理者が、同じルート・貼った記録・担当者名を見る）で、サーバーと画面の両方が使う決まり。
// サーバーやブラウザに依存しない部分だけを置く（テストしやすいように）。

export const LIMITS = {
  snapshotBytes: 3_000_000, // 共有するルート（一覧・順番・地図の線）の大きさの上限
  name: 60, // 共有の名前の文字数
  member: 40, // 担当者名の文字数
  membersPerTeam: 6, // 1班に登録できる担当者の数（1人目が運転手、2人目からが貼る係）
  teams: 20,
  boards: 2000,
  note: 200, // 「見つからない」の補足の文字数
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

/** 1班の担当者名の並び（1人目が運転手、2人目からが貼る係）。前の形（名前1つの文字）も読む。 */
export const memberList = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter((x) => typeof x === "string" && x);

/** 担当者名の入力を、保存する形（{ "0": ["運転手", "貼る係", ...], ... }、空は消す）にそろえる。 */
export function cleanMembers(input, teams) {
  const out = {};
  if (!input || typeof input !== "object") return out;
  for (const [k, v] of Object.entries(input)) {
    const i = Number(k);
    if (!Number.isInteger(i) || i < 0 || i >= Math.min(teams, LIMITS.teams)) continue;
    const names = (Array.isArray(v) ? v : [v])
      .map((x) => String(x ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, LIMITS.member))
      .filter(Boolean)
      .slice(0, LIMITS.membersPerTeam);
    if (names.length) out[i] = names;
  }
  return out;
}

/** 班ごとの運転手（担当者の1人目）。班の名前に使うので、班員にも見せる（互換のため leaders と呼ぶ）。 */
export function leadersOf(members) {
  const out = {};
  for (const [k, v] of Object.entries(members || {})) {
    const first = memberList(v)[0];
    if (first) out[k] = first;
  }
  return out;
}

/** 班の担当の呼び方（1人目が運転手、2人目からが貼る係）。 */
export const roleLabel = (j) => (j === 0 ? "運転手" : `貼る係${j}`);

/** 班の担当者を「運転手 山田／貼る係 佐藤・鈴木」の形にする。 */
export function crewText(names) {
  const [driver, ...posters] = (names || []).filter(Boolean);
  return [driver ? `運転手 ${driver}` : "", posters.length ? `貼る係 ${posters.join("・")}` : ""].filter(Boolean).join("／");
}

/** 班の名前（「2班」に、運転手の名前から「（山田班）」をつける）。 */
export function teamLabel(name, leader) {
  if (!leader) return name;
  return `${name}（${leader.endsWith("班") ? leader : `${leader}班`}）`;
}

/** 班ごとの進み具合（貼った数・全体の数・最後に貼った時刻・見つからない数・保留の数）。done は 番号 → 時刻（ms）。 */
export function teamProgress(plan, done, marks = {}) {
  return plan.routes.map((r) => {
    const times = r.numbers.map((n) => done[n]).filter(Boolean);
    const count = (s) => r.numbers.filter((n) => !done[n] && marks[n]?.status === s).length;
    return { done: times.length, total: r.numbers.length, last: times.length ? Math.max(...times) : null, missing: count("missing"), hold: count("hold") };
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
  const id = p.get("r"), key = p.get("k"), t = Number(p.get("t"));
  if (!id || !ID_RE.test(id)) return null;
  return { id, adminKey: key && KEY_RE.test(key) ? key : null, team: Number.isInteger(t) && t >= 1 && t <= LIMITS.teams ? t - 1 : null };
}

// ---------- 貼った以外の報告（見つからない・保留） ----------

/** 報告の種類。missing は理由つきで管理画面に上がる。hold はあとで回る。 */
export const MARKS = { missing: "見つからない", hold: "保留" };
/** 「見つからない」の理由の候補。 */
export const MISSING_REASONS = ["掲示場が見当たらない", "撤去・移設されていた", "近づけない（私有地・工事・積雪など）", "その他"];

/** 補足の文を、保存する形にそろえる（改行は残し、ほかの制御文字は除く）。 */
export const cleanNote = (s) => String(s ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, LIMITS.note);

/**
 * 班の掲示場を、回る順に分ける。
 *   active: まだ貼っておらず、報告もしていない（この順に回る）
 *   held: 保留にした / missing: 見つからないと報告した
 *   next: 次に向かう掲示場（active がなければ、保留にしたものに戻る）
 */
export function routeQueue(numbers, done, marks = {}) {
  const active = [], held = [], missing = [];
  for (const n of numbers) {
    if (done[n]) continue;
    const s = marks[n]?.status;
    (s === "missing" ? missing : s === "hold" ? held : active).push(n);
  }
  const revisit = !active.length && held.length > 0;
  return { active, held, missing, next: active[0] ?? held[0] ?? null, revisit };
}

/** stops（番号の並び）の from 番目から、まとめて案内する番号（まだ貼っておらず報告もしていないもの。from 自身は必ず入れる）。 */
export function batchFrom(numbers, from, done, marks = {}, max = 10) {
  const out = [];
  for (let i = from; i < numbers.length && out.length < max; i++) {
    const n = numbers[i];
    if (i === from || (!done[n] && !marks[n])) out.push(n);
  }
  return out;
}

// ---------- 班ごとのリンク ----------

/** 班のリンク（開くと、その班のルートがすぐ出る）。team は 0 から数える（リンクには 1 から書く）。 */
export function teamUrl(base, id, team) {
  const u = new URL(shareUrl(base, id));
  u.hash += `&t=${team + 1}`;
  return u.toString();
}

/** LINE で送る画面を開くリンク。 */
export const lineShareUrl = (text) => `https://line.me/R/share?text=${encodeURIComponent(text)}`;

// ---------- あとから入れる記録（写真・周りの状況・かかった時間） ----------

/** 掲示場の場所の鍵（緯度・経度を小数4桁＝約10m）。番号が変わっても、次の選挙で同じ場所の記録を探せる。 */
export const placeKey = (b) => `${(+b.lat).toFixed(4)},${(+b.lon).toFixed(4)}`;

/** 周りの状況の選択肢。 */
// 掲示場（掲示板）の状況。道路の状況ではなく、その掲示板のところのこと。前の版の記録にある「積雪あり」「凍結」などは、表示だけ残る
export const CONDITIONS = ["見つけにくい", "敷地内にある", "駐車できる場所がない", "道が狭い", "除雪されていない", "掲示板が傷んでいる"];
/** 貼る難しさ（5段階。1 がいちばん簡単）。 */
export const DIFFICULTY = ["とても簡単", "簡単", "普通", "難しい", "とても難しい"];
export const PHOTO_LIMITS = { perNote: 3, bytes: 900_000, mimes: ["image/jpeg", "image/webp", "image/png"] };

/** 記録の入力を、保存する形にそろえる（なければ null）。 */
export function cleanNoteInput(input) {
  const conditions = [...new Set((Array.isArray(input?.conditions) ? input.conditions : []).filter((c) => CONDITIONS.includes(c)))];
  const d = Number(input?.difficulty);
  const difficulty = Number.isInteger(d) && d >= 1 && d <= DIFFICULTY.length ? d : null;
  const note = cleanNote(input?.note);
  return { conditions, difficulty, note };
}

/** 前の記録（または出発）からの時間（秒）。6時間より長い・わからないときは null（休憩や翌日をまたいだもの）。 */
export function intervalSec(prevMs, nowMs) {
  if (!prevMs || !(nowMs >= prevMs)) return null;
  const s = Math.round((nowMs - prevMs) / 1000);
  return s <= 6 * 3600 ? s : null;
}

/** 「8分」「1時間5分」の形。 */
/** 「難しい（4/5）」の形。 */
export const fmtDifficulty = (d) => (d >= 1 && d <= DIFFICULTY.length ? `${DIFFICULTY[Math.round(d) - 1]}（${Math.round(d)}/5）` : "");

export function fmtMinutes(sec) {
  if (sec < 30) return "1分未満";
  const min = Math.round(sec / 60);
  return min >= 60 ? `${Math.floor(min / 60)}時間${min % 60 ? `${min % 60}分` : ""}` : `${min}分`;
}

/**
 * 前回までの実績から、班のルートにかかる時間を見積もる。
 * history: place → { avgSec, n }（前の記録からの時間＝移動と作業）。記録のない掲示場は数えない。
 */
export function historyEstimate(boards, history) {
  let sec = 0, known = 0;
  for (const b of boards) {
    const h = history?.[placeKey(b)];
    if (h?.avgSec) { sec += h.avgSec; known++; }
  }
  return { sec, known, total: boards.length, perBoard: known ? sec / known : 0 };
}

/** 全班へのお知らせの文の長さの上限。 */
export const NOTICE_MAX = 300;
/** お知らせの文を、保存する形にそろえる（改行は残す）。 */
export const cleanNotice = (s) => String(s ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, NOTICE_MAX);

/**
 * 紙の結果をまとめて入れるときの1行ずつを、保存する形にそろえる。
 *   items: [{ number, status: "done" | "missing" | "hold" | null（未に戻す）, note, at（貼った時刻 ms・任意） }]
 *   numbers: 入れてよい掲示場の番号（Set）。同じ番号は最後の行を使う。
 */
export function cleanResults(items, numbers) {
  const out = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    const number = String(it?.number ?? "");
    if (!numbers.has(number)) continue;
    const status = it.status == null || it.status === "" ? null : String(it.status);
    if (status !== null && status !== "done" && !MARKS[status]) continue;
    const at = Number(it.at);
    out.set(number, {
      number, status,
      note: status && status !== "done" ? cleanNote(it.note) || null : null,
      at: status === "done" && Number.isFinite(at) && at > 0 ? Math.round(at) : null,
    });
  }
  return [...out.values()];
}

/**
 * 紙に書いた貼った時刻から、掲示場ごとのかかった時間（秒）を出す。
 *   rows: cleanResults の結果 / earlier: 同じ班のほかの記録と出発の時刻（ms）
 * 時刻を書いた「貼った」だけを、時刻の順に並べて、その前の記録（または出発）からの時間にする。
 */
export function paperIntervals(rows, earlier = []) {
  const times = earlier.filter((t) => t > 0);
  const out = {};
  for (const r of rows.filter((x) => x.status === "done" && x.at).sort((a, b) => a.at - b.at)) {
    const prev = times.filter((t) => t < r.at).reduce((m, t) => Math.max(m, t), 0);
    out[r.number] = intervalSec(prev || null, r.at);
    times.push(r.at);
  }
  return out;
}

/** 「10:35」を、その日（day: 「2026-12-15」）の時刻（ms）にする。読めなければ null。 */
export function clockToMs(day, hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ""));
  if (!m || !d || +m[1] > 23 || +m[2] > 59) return null;
  return new Date(+d[1], +d[2] - 1, +d[3], +m[1], +m[2]).getTime();
}

/**
 * 残りの掲示場を、ほかの班に付け替える（順番はこのあと計算し直す）。
 *   from・to: 班の番号の並び / moving: 付け替える番号
 * 返す from は付け替えたものを除いた並び、to は元の並びの後ろに付け替えたものを足した並び。
 */
export function moveBoards(from, to, moving) {
  const set = new Set(moving.filter((n) => from.includes(n) && !to.includes(n)));
  return { from: from.filter((n) => !set.has(n)), to: [...to, ...from.filter((n) => set.has(n))], moved: set.size };
}
