// 画面（準備・ルート・班ごとの巡回・地図・CSV の取り込み）。
import * as C from "./core.js";
import { addressSearchUrl, parseAddressResults, searchPlaces } from "./places.js";
import { insidePolygon } from "./roads.js";
import {
  LOADS, MAX_TEAMS, MODES, ROAD_FACTOR, estimateMinutes, formatDuration, formatRoadKm, remaining, routeText,
  DEFAULT_SNOW, SNOW_LEVELS, snowSpeed, stopCostMeters, teamColor, teamName,
} from "./plan.js";
import { PROJECT_NAME_MAX, adminProject, clear, createProject, currentProject, deleteProject, load, loadIndex, projectOfRoom, renameProject, save, switchProject } from "./store.js";
import { createRoom, deleteNote, renameRoom, fetchHistory, fetchRoom, replaceSnapshot, saveMembers, sendDone, sendMark, sendNote, sendNotice, sendResults, sendStart } from "./room.js";
import { qrSvg } from "./qr.js";
import { NOTICE_MAX, clockToMs, moveBoards } from "./share.js";
import { crewText, roleLabel } from "./share.js";
import { CONDITIONS, DIFFICULTY, PHOTO_LIMITS, fmtDifficulty, fmtMinutes, historyEstimate, placeKey } from "./share.js";
import { MARKS, MISSING_REASONS, batchFrom, cleanNote, leadersOf, lineShareUrl, memberList, parseShareHash, routeQueue, shareUrl, teamLabel, teamProgress, teamUrl } from "./share.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const DEFAULT_SETTINGS = { mode: "driving", snow: DEFAULT_SNOW, workMin: 3, teams: 1, returnToStart: true, endFixed: false, skipDone: true, roads: true };
const CITY = { name: "小諸市", center: [36.3275, 138.4256], zoom: 13 };
/** アプリに同梱した、小諸市のポスター掲示場の一覧（誰が開いても同じ一覧を使えるように）。 */
const KOMORO_LIST = { url: "data/komoro-boards.csv", name: "小諸市のポスター掲示場" };
const BUSY_TEXT = "ルートを計算しています…";

const saved = load() || {};
const state = {
  list: saved.list || null, // { name, boards: [{ number, name, address, lat, lon }] }
  start: saved.start || null, // { lat, lon, label }
  end: saved.end || null, // 終点（出発地点に戻らず、終点を決めるとき）
  teamPlaces: saved.teamPlaces || [], // 班ごとに変えた出発地点・終点 [{ start, end }]（ないものは共通）
  settings: { ...DEFAULT_SETTINGS, ...saved.settings },
  // { routes: [{ numbers, distance, path, fromHere, start, end }], start, end, mode, workMin, returnToStart, roads, exact, baseline, unsnapped }
  plan: saved.plan || null,
  done: saved.done || {}, // 番号 → 貼った時刻
  marks: saved.marks || {}, // 番号 → { status: "missing"|"hold", note, at, team }（貼った以外の報告）
  team: saved.team || 0,
  // 進捗の共有 { id, adminKey（管理用のリンクで開いたときだけ）, name, updatedAt, members（管理用のみ。班→[名前…]）, leaders（班→運転手の名前。全員）, by（番号→班） }
  room: saved.room || null,
  // 「これまでの記録」に使う、前の選挙の共有（ルームの id の並び）。プロジェクトごとに選ぶ。共有中は班員にも同じものを使う
  history: Array.isArray(saved.history) ? saved.history : [],
};
/** 共有中に、まだサーバーへ届いていない記録（番号 → { kind: "done", on } か { kind: "mark", status, note }）。 */
const pending = {};
const POLL_MS = 15000;
const MEMBERS_MAX = 6; // share.js の LIMITS.membersPerTeam と同じ
/** 班のURLで開いた班員（管理用の鍵を持たない人）。画面をいちばん少なくする。 */
const isMember = () => !!state.room && !state.room.adminKey;
// 班のURLで開いた班員は、開き直しても自分の班の画面から始める
let view = state.plan ? (isMember() && state.room.team != null ? "team" : "plan") : "setup";
let importDraft = null; // { name, table, mapping }
let importReport = null; // { count, issues, outsideJapan }
let pickPoint = null;
let pickTarget = "start"; // 地図で選ぶ地点（選ぶ対象。下の teamTarget を参照）
let places = []; // 小諸市の場所の一覧（[名前, 種類, 緯度, 経度, よみ]）
const results = {}; // 名前で探した結果（選ぶ対象ごと）
let printTeam = null; // 印刷する班（null は全班）
let printMaps = []; // 印刷用の地図（描き直すときに片づける）
let noteNumber = null; // 記録を入れている掲示場の番号
let notePhotos = []; // 選んだ写真（縮めたもの）[{ mime, data, url }]
let records = {}; // 場所 → { avgSec, n, notes }（サーバーから。前回までの実績と記録）
let reporting = null; // 「見つからない」の理由を入れている掲示場の番号
let editingTeam = null; // 出発地点・終点を変えている班 { i, which }
let bulkTeam = 0; // 紙の結果を入れている班
let moveFrom = 0, moveTo = null; // 残りを付け替える班（から・へ）
let noticeDraft = ""; // 書きかけのお知らせ
let mapFocus = "all"; // 班の画面の地図: all = 全体、next = 次の掲示場に寄せる
let hideDone = localStorage.getItem("pn-hide-done") === "1"; // 班の一覧で、貼り終えた掲示場を隠す
let quick = { n: null, conds: new Set() }; // 「貼った」などの前に選んだ、その場の状況
let projectsBack = null; // プロジェクトの画面から戻る先
let boundary = null; // 市の境界（[[lat, lon], ...] の輪の並び）

/** 市の中か（境界を読めていないときは中として扱う）。 */
const inCity = (p) => !boundary || insidePolygon(p, boundary);
/** 道のりに掛ける係数（道に沿って計算したルートは 1）。 */
const factorOf = (plan) => (plan.roads ? 1 : ROAD_FACTOR);
/** ルートの終点（出発地点に戻るなら出発地点、どこで終えてもよいなら null）。 */
const planEnd = (plan) => (plan.returnToStart ? plan.start : plan.end || null);
/** 班のルートの出発地点と終点（班ごとに決めていなければ共通のもの。終点 null はどこで終えてもよい）。 */
const routeStart = (plan, r) => r.start || plan.start;
const routeEnd = (plan, r) => (r.start ? r.end : planEnd(plan));
const samePoint = (a, b) => !!a && !!b && a.lat === b.lat && a.lon === b.lon;
/** 班の名前（「2班（山田班）」。運転手＝担当者の1人目の名前から）。 */
const teamTitle = (i, k = state.plan?.routes.length || 1) =>
  teamLabel(teamName(i, k), state.room?.leaders?.[i] || leadersOf(state.room?.members)[i]);
/** 班の担当者名をつないだ文字（管理用のリンクで開いたときだけ）。 */
const membersText = (i) => crewText(memberList(state.room?.members?.[i]));

/** 選ぶ対象: "start"・"end"（共通）か、"team-<番号>-start"・"team-<番号>-end"（班ごと）。 */
function teamTarget(target) {
  const m = /^team-(\d+)-(start|end)$/.exec(target);
  return m ? { i: +m[1], which: m[2] } : null;
}
function getPlace(target) {
  const t = teamTarget(target);
  return t ? state.teamPlaces[t.i]?.[t.which] || null : state[target];
}
function labelOf(target) {
  const t = teamTarget(target);
  const base = { start: "出発地点", end: "終点" };
  return t ? `${t.i + 1}班の${base[t.which]}` : base[target];
}

/** 班 i の実際の出発地点と終点（共通の設定を当てはめたもの）。終点 null はどこで終えてもよい。 */
function teamDepot(i) {
  const tp = state.teamPlaces[i] || {};
  const { settings } = state;
  const start = tp.start || state.start;
  const end = tp.end || (settings.returnToStart ? start : settings.endFixed ? state.end : null);
  return { start, end, mode: tp.mode || settings.mode, snow: tp.snow || settings.snow, load: tp.load || "normal" };
}
/** 班ごとに変えた設定があるか（出発地点・終点・移動手段・雪道の慣れ・担当量）。 */
const teamChanged = (tp) => !!(tp?.start || tp?.end || tp?.mode || tp?.snow || (tp?.load && tp.load !== "normal"));
const hasTeamPlaces = (teams) => state.teamPlaces.slice(0, teams).some(teamChanged);
/** 班のルートの移動手段（班ごとに決めていなければ共通のもの）。 */
const routeMode = (plan, r) => r.mode || plan.mode;
/** 計算したときの雪道の慣れ（この機能より前に計算したルートは「慣れている」と同じ）。 */
const planSnow = (plan) => plan.snow || "expert";
/** 班のルートの雪道の慣れ（班ごとに決めていなければ共通のもの）。 */
const routeSnow = (plan, r) => r.snow || planSnow(plan);
const mixedSnow = (plan) => new Set(plan.routes.map((r) => routeSnow(plan, r))).size > 1;
/** 所要時間の見積もりに使った速さ（移動手段と雪道の慣れの組ごと）。 */
const speedText = (plan) => {
  const combos = new Map();
  for (const r of plan.routes) {
    const m = routeMode(plan, r), s = routeSnow(plan, r);
    const label = `${MODES[m]?.label}${mixedSnow(plan) ? `（${SNOW_LEVELS[s]?.label}）` : ""}`;
    combos.set(label, `${label}${Math.round(MODES[m]?.kmh * snowSpeed(s) * 10) / 10}km/h`);
  }
  return [...combos.values()].join("・");
};
/** ルートの説明に添える、雪道の慣れの一文。 */
const snowNote = (plan) => {
  if (mixedSnow(plan)) {
    return `雪道・凍結への慣れは班ごとに、不慣れな班ほど狭い道・急な坂・橋を避けた道を選んでいます。${plan.roads ? "" : "（直線距離で計算したので、道の選び方は変わらず、時間だけ班ごとに見積もっています）"}`;
  }
  const s = routeSnow(plan, plan.routes[0] || {});
  if (s === "expert") return "";
  return `雪道・凍結に「${SNOW_LEVELS[s].label}」として、${s === "beginner" ? "狭い道・急な坂・橋をできるだけ避けた" : "急な坂や狭い道を少し避けた"}順です。${plan.roads ? "" : "（直線距離で計算したので、道の選び方は変わらず、時間だけゆっくりめに見積もっています）"}`;
};
const SNOW_HINTS = {
  beginner: "幹線道路を優先し、狭い道・未舗装・急な坂・橋をできるだけ避けます。時間はゆっくりめに見積もります。",
  normal: "急な坂や狭い道は少し避けます。",
  expert: "雪のないときと同じ、いちばん短い道のりで探します。",
};
/** 班ごとに出発地点・終点が違うルートか（移動手段だけを変えたときは違わない）。 */
const placesVary = (plan) => plan.routes.some((r) => {
  if (!r.start) return false;
  const common = planEnd(plan);
  return !samePoint(r.start, plan.start) || (r.end ? !samePoint(r.end, common) : common != null);
});
/** 班ごとに移動手段が違うルートか。 */
const mixedModes = (plan) => new Set(plan.routes.map((r) => routeMode(plan, r))).size > 1;

function persist() {
  const { list, start, end, teamPlaces, settings, plan, done, marks, team, room, history } = state;
  if (!save({ list, start, end, teamPlaces, settings, plan, done, marks, team, room, history })) toast("この端末に保存できませんでした。容量がいっぱいの可能性があります。");
}

function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 3000);
}

function setBusy(text) {
  document.body.classList.toggle("busy", !!text);
  $("#busytext").textContent = text || "";
}

function go(next) {
  view = next;
  render();
  window.scrollTo(0, 0);
}

const byNumber = () => new Map((state.list?.boards || []).map((b) => [b.number, b]));
const doneCount = () => (state.list?.boards || []).filter((b) => state.done[b.number]).length;
const navUrl = (stops, mode = state.plan?.mode || state.settings.mode) => C.googleMapsNavUrl(stops, mode);
const fmtLatLon = (p) => `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;

// ---------- 画面 ----------
function setHeader(title, back) {
  $("#htitle").textContent = title;
  // 班員の自分の班の画面では、左上を「全体の状況」にする
  const toStatus = view === "team" && isMember();
  $("#hstatus").hidden = !toStatus;
  $("#htitle").hidden = toStatus;
  // 班員の画面では出さない。ただし、この端末で管理用のURLも開いていれば「管理画面」として出す（管理する人が戻れるように）
  const backToAdmin = isMember() && !!adminProject(state.room?.id);
  $("#hproj").hidden = view === "projects" || (isMember() && !backToAdmin);
  $("#hproj").textContent = backToAdmin ? "管理画面" : "プロジェクト";
  const b = $("#hback");
  b.hidden = !back;
  b.onclick = back ? () => go(back) : null;
}

/**
 * アドレス欄を、今の役割のURLにそろえる（管理用 #r=…&k=… / 班 #r=…&t=… / 全班 #r=…）。
 * 画面はスマホに残したものではなくURLで決まるので、ブックマークや開き直しでも同じ画面になる。
 */
let joining = true; // 起動時・URLが変わったときに、URLを読み終えるまでは書き換えない
function roleHash() {
  const r = state.room;
  if (!r?.id) return "";
  if (r.adminKey) return `#r=${r.id}&k=${r.adminKey}`;
  return r.team != null ? `#r=${r.id}&t=${r.team + 1}` : `#r=${r.id}`;
}
function syncUrl() {
  if (joining) return;
  const h = roleHash();
  if (location.hash !== h) history.replaceState(null, "", location.pathname + h);
}

function render() {
  document.body.dataset.view = view;
  syncUrl();
  printMaps.forEach((m) => m.remove());
  printMaps = [];
  const v = $("#view");
  ({ status: renderStatus, projects: renderProjects, setup: renderSetup, import: renderImport, plan: renderPlan, team: renderTeam, pick: renderPick, admin: renderAdmin, links: renderLinks, note: renderNote, print: renderPrint, bulk: renderBulk, move: renderMove })[view](v);
  updateMap();
  if (["plan", "team", "note", "admin"].includes(view)) loadHistory();
}

/** 出発地点・終点を、名前・住所・地図・現在地・緯度経度で決める部品。 */
function placePicker(target) {
  const p = getPlace(target), label = labelOf(target);
  return `
      ${p ? `<p class="chosen"><b>${esc(p.label || label)}</b><br><span class="muted small">${fmtLatLon(p)}</span></p>` : `<p class="muted">まだ決めていません。</p>`}
      ${p && !inCity(p) ? `<p class="warn">${label}が小諸市の外です。道から遠いときは、${label}との距離を直線で見積もります。</p>` : ""}
      <form class="inline" data-form="search" data-target="${target}">
        <input name="q" type="search" enterkeyhint="search" autocomplete="off" placeholder="例: 小諸駅、相生町3" aria-label="${label}を名前や住所で探す">
        <button class="btn small">探す</button>
      </form>
      <ul class="results" id="results-${target}">${resultItems(target)}</ul>
      <div class="row">
        <button class="btn outline small" data-act="pick" data-target="${target}">地図で選ぶ</button>
        <button class="btn outline small" data-act="here" data-target="${target}">現在地を使う</button>
      </div>
      <details class="ll">
        <summary>緯度・経度で入れる</summary>
        <form class="inline" data-form="latlon" data-target="${target}">
          <input name="ll" inputmode="decimal" autocomplete="off" placeholder="例: 36.3265,138.4255" aria-label="${label}の緯度,経度">
          <button class="btn small outline">決める</button>
        </form>
      </details>`;
}

function resultItems(target) {
  return (results[target] || []).map((r, i) => `<li><button type="button" class="result" data-act="choose" data-target="${target}" data-i="${i}">
    ${esc(r.name)}<small>${esc(r.kind)}</small></button></li>`).join("");
}

function showResults(target, list, emptyText = "") {
  results[target] = list;
  const ul = document.getElementById(`results-${target}`);
  if (ul) ul.innerHTML = list.length ? resultItems(target) : emptyText ? `<li class="muted small">${esc(emptyText)}</li>` : "";
}

/** 同梱の場所の一覧と、読み込んだ掲示場から探す（打つたびに呼ぶ）。 */
function searchLocal(target, q) {
  showResults(target, searchPlaces(q, places, state.list?.boards || []));
}

/** 「探す」を押したとき: 一覧から探し、住所としても国土地理院の住所検索で探す。 */
async function searchAll(target, q) {
  const local = searchPlaces(q, places, state.list?.boards || []);
  showResults(target, local);
  if (!q.trim()) return;
  try {
    const res = await fetch(addressSearchUrl(q));
    const found = parseAddressResults(await res.json(), (p) => inCity(p));
    const merged = [...local, ...found].slice(0, 10);
    showResults(target, merged, "見つかりませんでした。別の言い方や、地図で選んでください。");
  } catch {
    showResults(target, local, "見つかりませんでした（住所の検索にはネットへの接続が必要です）。");
  }
}

/** 班ごとの出発地点・終点（変えていない班は共通のもの）。 */
function teamPlacesCard() {
  const { settings } = state;
  const commonEnd = settings.returnToStart ? "出発地点に戻る" : settings.endFixed ? state.end?.label || "（終点が未定）" : "どこで終えてもよい";
  const rows = Array.from({ length: settings.teams }, (_, i) => {
    const tp = state.teamPlaces[i] || {};
    const common = "<small>（共通）</small>";
    const startText = tp.start ? esc(tp.start.label || "出発地点") : `${esc(state.start?.label || "未定")}${common}`;
    const endText = tp.end ? esc(tp.end.label || "終点")
      : tp.start && settings.returnToStart ? `この班の出発地点に戻る${common}` : `${esc(commonEnd)}${common}`;
    const editing = editingTeam?.i === i ? editingTeam.which : null;
    const editor = editing
      ? `<div class="tp-edit">${placePicker(`team-${i}-${editing}`)}
          <button class="btn outline small wide" data-act="closeTeam">閉じる</button></div>`
      : "";
    return `<li style="--c:${teamColor(i)}">
      <div class="tp-head"><span class="dot"></span><b>${i + 1}班</b></div>
      <div class="tp-line">出発: ${startText}</div>
      <div class="tp-line">終点: ${endText}</div>
      <label class="tp-line tp-mode">移動手段
        <select name="teamMode" data-i="${i}">
          <option value="">共通（${esc(MODES[settings.mode]?.label)}）</option>
          ${Object.entries(MODES).map(([k, m]) => `<option value="${k}" ${tp.mode === k ? "selected" : ""}>${m.label}</option>`).join("")}
        </select>
      </label>
      <label class="tp-line tp-mode">雪道・凍結に
        <select name="teamSnow" data-i="${i}">
          <option value="">共通（${esc(SNOW_LEVELS[settings.snow]?.label)}）</option>
          ${Object.entries(SNOW_LEVELS).map(([k, s]) => `<option value="${k}" ${tp.snow === k ? "selected" : ""}>${s.label}</option>`).join("")}
        </select>
      </label>
      <label class="tp-line tp-mode">担当量
        <select name="teamLoad" data-i="${i}">
          ${Object.entries(LOADS).map(([k, l]) => `<option value="${k}" ${(tp.load || "normal") === k ? "selected" : ""}>${l.label}${k === "light" ? "（高齢の方など）" : k === "heavy" ? "（慣れた班）" : ""}</option>`).join("")}
        </select>
      </label>
      <div class="row">
        <button class="btn outline small" data-act="editTeam" data-i="${i}" data-which="start">出発地点を変える</button>
        <button class="btn outline small" data-act="editTeam" data-i="${i}" data-which="end">終点を変える</button>
        ${teamChanged(tp) ? `<button class="btn outline small" data-act="resetTeam" data-i="${i}">共通に戻す</button>` : ""}
      </div>
      ${editor}
    </li>`;
  });
  return `
    <div class="teamplaces">
      <p class="hint">班ごとに出発地点・終点・移動手段・雪道の慣れ・担当量を変えられます。変えない班は、上の出発地点・終わる場所・移動手段・雪道の慣れと同じで、担当量は普通です。担当量が「少なめ」の班には、掲示場を少なく割り当てます。</p>
      <ul>${rows.join("")}</ul>
    </div>`;
}

const stepBadge = (n, ok) => `<span class="step${ok ? " ok" : ""}" aria-label="${n}${ok ? "（済み）" : ""}">${ok ? "✓" : n}</span>`;

/** いま開いているプロジェクトの名前（押すとプロジェクトの画面へ）。 */
function projectLine() {
  if (isMember()) return "";
  const p = currentProject();
  return `<button class="projline" data-act="projects"><span class="muted small">プロジェクト</span><b>${esc(p?.name || "")}</b><span class="go">切り替え・新しく作る</span></button>`;
}

const fmtDate = (ms) => new Date(ms).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });

function renderProjects(v) {
  setHeader("プロジェクト", projectsBack || (state.plan ? "plan" : "setup"));
  const index = loadIndex();
  v.innerHTML = `
    <p class="intro">選挙ごとにプロジェクトを分けると、掲示場の一覧・出発地点・ルート・貼った記録・班のURLを、別々に残せます。前の選挙の記録は、写真や「前回までの実績」として次の選挙でも使えます。</p>
    <ul class="projects">
      ${index.items.map((p) => {
        const cur = p.id === index.current;
        return `<li class="${cur ? "current" : ""}">
          <button class="pmain" data-act="openProject" data-id="${esc(p.id)}">
            <b>${esc(p.name)}</b>${cur ? '<span class="mode-tag">開いている</span>' : ""}${p.roomId ? '<span class="mode-tag">共有中</span>' : ""}
            <small>${p.total ? `${esc(p.listName)} ${p.total}か所${p.teams ? `・${p.teams}班` : "・ルートはまだ"}${p.doneCount ? `・貼った ${p.doneCount}か所` : ""}` : "まだ何も入っていません"}</small>
            <small>更新 ${fmtDate(p.updatedAt)}・作成 ${fmtDate(p.createdAt)}</small>
          </button>
          <div class="pacts">
            <button class="go" data-act="renameProject" data-id="${esc(p.id)}">名前を変える</button>
            <button class="go danger" data-act="deleteProject" data-id="${esc(p.id)}">消す</button>
          </div>
        </li>`;
      }).join("")}
    </ul>
    <form class="card" data-form="newProject">
      <h2>新しいプロジェクトを作る</h2>
      <p class="hint">小諸市の掲示場の一覧が入った状態の、最初の設定から始まります。</p>
      <input name="name" maxlength="${PROJECT_NAME_MAX}" placeholder="例: 2027年4月 小諸市議会議員選挙" aria-label="プロジェクトの名前" class="pname">
      <button class="btn wide" type="submit">作って開く</button>
    </form>
    <p class="privacy">🔒 プロジェクトは、この端末の中だけに保存します（班のURLを発行したものは、ルートと記録をサーバーにも置きます）。</p>`;
}

/** プロジェクトを開き直す（画面の状態をまっさらにするため、読み込み直す）。 */
function reopen() {
  location.hash = "";
  location.reload();
}

/** 「これまでの記録」に使う前の選挙を、このプロジェクトで選ぶ。選べるのは、この端末にあって共有したことのあるプロジェクト。 */
function historyCard() {
  const index = loadIndex();
  const seen = new Set([state.room?.id].filter(Boolean));
  const others = index.items.filter((p) => p.id !== index.current && p.roomId && !seen.has(p.roomId) && seen.add(p.roomId));
  const known = new Set(others.map((p) => p.roomId));
  const unknown = state.history.filter((r) => !known.has(r)).length;
  return `<section class="card">
      <h2>これまでの記録</h2>
      <p class="hint">班の画面の「参考」や「前回までの実績」、記録の画面の「これまでの記録」に、どの選挙の記録を出すかを選びます。このプロジェクトで入れた記録は、いつも出ます。</p>
      ${others.length ? `<p class="label">参考にする前の選挙</p>${others.map((p) => `<label class="check"><input type="checkbox" name="historyRoom" value="${esc(p.roomId)}" ${state.history.includes(p.roomId) ? "checked" : ""}> ${esc(p.name)}<small class="muted">（${fmtDate(p.updatedAt)}）</small></label>`).join("")}`
        : `<p class="muted small">前の選挙のプロジェクト（班のURLを発行したもの）がこの端末にあると、ここで選べます。今はこのプロジェクトの記録だけを出します。</p>`}
      ${unknown ? `<p class="small muted">この端末にないプロジェクトの記録も ${unknown}件 選ばれています（班のURLから開いたため）。</p>` : ""}
    </section>`;
}

function renderSetup(v) {
  setHeader("ポスターナビ 小諸市", state.plan ? "plan" : null);
  const { list, start, settings } = state;
  const dc = doneCount();
  const outside = list ? list.boards.filter((b) => !inCity(b)).length : 0;
  const endReady = settings.returnToStart || !settings.endFixed || state.end;
  const ready = list?.boards.length && start && endReady;
  const report = importReport
    ? `<div class="note">${importReport.count}か所を取り込みました。${importReport.issues.length ? `取り込めなかった行が${importReport.issues.length}行あります。` : ""}
        ${importReport.outsideJapan ? `<br>日本の外にある掲示場が${importReport.outsideJapan}か所あります。緯度と経度が入れ替わっていないか確かめてください。` : ""}
        ${importReport.issues.length ? `<details><summary>取り込めなかった行</summary><ul>${importReport.issues.slice(0, 50).map((i) => `<li>${i.line}行目: ${esc(i.reason)}</li>`).join("")}</ul></details>` : ""}</div>`
    : "";
  v.innerHTML = `
    ${projectLine()}
    <p class="intro">小諸市の道路データ（OpenStreetMap）を使って、道に沿った距離で、掲示場を回る短い順番を探します。</p>
    <section class="card">
      <h2>${stepBadge(1, list?.boards.length)}掲示場の一覧</h2>
      ${list ? `<p><b>${esc(list.name)}</b>　${list.boards.length}か所${dc ? `（貼り終えた ${dc}か所）` : ""}</p>` : `<p class="muted">まだありません。小諸市の掲示場を入れるか、CSV を読み込んでください。</p>`}
      ${report}
      ${outside ? `<p class="warn">小諸市の外にある掲示場が${outside}か所あります。道路データは市の周り約1kmまでなので、遠い掲示場は直線距離で見積もります。</p>` : ""}
      <div class="row">
        <button class="btn outline" data-act="csv">ほかの一覧をCSVで読み込む</button>
      </div>
      <p class="hint">CSV の列は「番号・掲示場名・緯度・経度」（設置場所はあれば）。見出しの名前が違っても自動で割り当てます。</p>
    </section>

    <section class="card">
      <h2>${stepBadge(2, start)}出発地点</h2>
      ${placePicker("start")}
    </section>

    <section class="card">
      <h2>${stepBadge(3, endReady)}終わる場所</h2>
      <label class="check"><input type="checkbox" name="returnToStart" ${settings.returnToStart ? "checked" : ""}> 最後に出発地点へ戻る</label>
      ${settings.returnToStart ? "" : `
        <div class="seg" role="radiogroup" aria-label="終わる場所">
          <label><input type="radio" name="endFixed" value="0" ${settings.endFixed ? "" : "checked"}><span>どこで終えてもよい</span></label>
          <label><input type="radio" name="endFixed" value="1" ${settings.endFixed ? "checked" : ""}><span>終点を決める</span></label>
        </div>
        ${settings.endFixed ? placePicker("end") : `<p class="hint">最後の掲示場で終わる、いちばん短い順を探します。</p>`}`}
    </section>

    <section class="card">
      <h2>${stepBadge(4, true)}回り方</h2>
      <div class="seg" role="radiogroup" aria-label="移動手段">
        ${Object.entries(MODES).map(([k, m]) => `<label><input type="radio" name="mode" value="${k}" ${settings.mode === k ? "checked" : ""}><span>${m.label}</span></label>`).join("")}
      </div>
      <fieldset class="snow">
        <legend>雪道・凍結に</legend>
        <div class="seg" role="radiogroup" aria-label="雪道・凍結への慣れ">
          ${Object.entries(SNOW_LEVELS).map(([k, s]) => `<label><input type="radio" name="snow" value="${k}" ${settings.snow === k ? "checked" : ""}><span>${s.label}</span></label>`).join("")}
        </div>
        <p class="hint">${SNOW_HINTS[settings.snow] ?? ""}</p>
      </fieldset>
      <label class="field">1か所の作業時間<span><input type="number" name="workMin" min="0" max="60" step="1" value="${settings.workMin}"> 分</span></label>
      <label class="field">何班で分けるか
        <select name="teams" class="teams-select">
          ${Array.from({ length: MAX_TEAMS }, (_, i) => `<option value="${i + 1}" ${settings.teams === i + 1 ? "selected" : ""}>${i === 0 ? "分けない（1班）" : `${i + 1}班`}</option>`).join("")}
        </select>
      </label>
      ${settings.teams > 1 ? teamPlacesCard() : ""}
      <label class="check"><input type="checkbox" name="roads" ${settings.roads ? "checked" : ""}> 道に沿った距離で計算する（車は一方通行も守る）</label>
      ${dc ? `<label class="check"><input type="checkbox" name="skipDone" ${settings.skipDone ? "checked" : ""}> 貼り終えた${dc}か所は除く</label>` : ""}
    </section>

    <div class="cta">
      <button class="btn big" data-act="solve" ${ready ? "" : "disabled"}>ルートを探す</button>
      ${ready ? "" : `<p class="hint center">${[list?.boards.length ? "" : "掲示場の一覧", start ? "" : "出発地点", endReady ? "" : "終点"].filter(Boolean).join("・")}を決めると、探せます。</p>`}
    </div>

    ${historyCard()}
    <details class="card manage">
      <summary>データの管理</summary>
      <div class="row">
        <button class="btn outline small" data-act="clearDone" ${dc ? "" : "disabled"}>貼った記録を消す</button>
        <button class="btn danger small" data-act="clearAll">このプロジェクトを最初からやり直す</button>
      </div>
      <p class="hint">ほかの選挙のルートや記録は消えません。選挙を分けて残したいときは、上の「プロジェクト」から新しく作ってください。</p>
    </details>
    <p class="privacy">🔒 一覧・出発地点・貼った記録は、この端末の中だけに保存します。サーバーには送りません。</p>`;
}

function renderImport(v) {
  setHeader("列の割り当て", "setup");
  const { name, table, mapping } = importDraft;
  const p = C.mappingProblems(mapping);
  const opt = (i, sel) => `<option value="${i}" ${sel ? "selected" : ""}>${esc(table.headers[i] || `${i + 1}列目`)}</option>`;
  v.innerHTML = `
    <section class="card">
      <h2>${esc(name)}</h2>
      <p class="muted">${table.rows.length}行・${table.encoding}</p>
      ${C.FIELDS.map((f) => `
        <label class="field">${f.label}${f.required ? "" : "（任意）"}
          <select data-field="${f.key}">
            <option value="">（使わない）</option>
            ${table.headers.map((_, i) => opt(i, mapping[f.key] === i)).join("")}
          </select>
        </label>`).join("")}
      ${p.missing.length ? `<p class="warn">「${p.missing.join("・")}」の列を選んでください。</p>` : ""}
      ${p.dup.length ? `<p class="warn">「${p.dup.join("・")}」が同じ列になっています。</p>` : ""}
      <div class="row">
        <button class="btn" data-act="doImport" ${p.ok ? "" : "disabled"}>取り込む</button>
        <button class="btn outline" data-act="setup">やめる</button>
      </div>
    </section>`;
}

function planSummary() {
  const plan = state.plan;
  const total = plan.routes.reduce((s, r) => s + r.numbers.length, 0);
  const dist = plan.routes.reduce((s, r) => s + r.distance, 0);
  const gain = plan.baseline && plan.routes.length === 1 ? 1 - plan.routes[0].distance / plan.baseline : 0;
  return { total, dist, gain };
}

function renderPlan(v) {
  setHeader("ルート", null);
  const plan = state.plan;
  const { total, dist, gain } = planSummary();
  const k = plan.routes.length;
  const boards = byNumber();
  const f = factorOf(plan);
  const how = plan.roads
    ? `道に沿った距離（OpenStreetMap の道路データ${plan.routes.some((r) => routeMode(plan, r) === "driving") ? "。車は一方通行も守る" : ""}）で${plan.exact ? "、最短の順です。" : "、十分に短い順です（最短とは限りません）。"}`
    : `直線距離で${plan.exact ? "、最短の順です。" : "、十分に短い順です（最短とは限りません）。"}道のりは、直線距離の${ROAD_FACTOR}倍で見積もった目安です。`;
  const far = plan.unsnapped?.length
    ? `<p class="warn">道から400m以上離れていた掲示場（${plan.unsnapped.slice(0, 10).map(esc).join("、")}${plan.unsnapped.length > 10 ? " ほか" : ""}）は、直線距離×${ROAD_FACTOR}で見積もりました。緯度・経度を確かめてください。</p>`
    : "";
  const farStart = plan.startUnsnapped ? `<p class="warn">出発地点が道から400m以上離れているため、出発地点からの距離は直線で見積もりました。</p>` : "";
  v.innerHTML = `${projectLine()}${noticeBanner()}
    <section class="card">
      <h2>${k > 1 ? `${total}か所を${k}班に分けました` : `${total}か所を回るルート`}</h2>
      <p>道のり ${formatRoadKm(dist, f)}（${mixedModes(plan) ? "移動手段は班ごと" : MODES[routeMode(plan, plan.routes[0])]?.label}・1か所${plan.workMin}分）${placesVary(plan) ? "・班ごとの出発地点・終点" : plan.returnToStart ? "・出発地点に戻る" : plan.end ? `・${esc(plan.end.label || "終点")}で終わる` : "・最後の掲示場で終わる"}</p>
      ${gain > 0.001 ? `<p class="good">一覧の順に回るより <b>${Math.round(gain * 100)}%</b> 短くなりました（${formatRoadKm(plan.baseline, f)} → ${formatRoadKm(plan.routes[0].distance, f)}）</p>` : ""}
      <p class="hint">${how}${snowNote(plan)}時間は、${speedText(plan)} と作業時間から出した目安です。</p>
      ${far}${farStart}
    </section>
    <ul class="teams">
      ${plan.routes.map((r, i) => {
        const left = remaining(r.numbers, state.done).length;
        const min = estimateMinutes(r.distance, r.fromHere ? left : r.numbers.length, routeMode(plan, r), plan.workMin, f, routeSnow(plan, r));
        const first = boards.get(r.numbers[0]);
        return `<li><button class="team" data-act="team" data-i="${i}" style="--c:${teamColor(i)}">
          <span class="dot"></span>
          <span class="tmain"><b>${esc(teamTitle(i, k))}</b>${membersText(i) ? `<span class="mode-tag">${esc(membersText(i))}</span>` : ""}${mixedModes(plan) ? `<span class="mode-tag">${MODES[routeMode(plan, r)]?.label}</span>` : ""}${mixedSnow(plan) ? `<span class="mode-tag">雪道${SNOW_LEVELS[routeSnow(plan, r)]?.label}</span>` : ""}${r.load && r.load !== "normal" ? `<span class="mode-tag">担当${LOADS[r.load]?.label}</span>` : ""}　${r.numbers.length}か所・${r.fromHere ? "残り" : ""}${formatRoadKm(r.distance, f)}・${formatDuration(min)}
            ${(() => { const e = historyEstimate(r.numbers.map((n) => boards.get(n)).filter(Boolean), records); return e.known ? `<small>前回までの実績から 約${fmtMinutes(e.sec)}（記録のある${e.known}か所分）</small>` : ""; })()}
            ${left < r.numbers.length ? `<span class="bar" aria-hidden="true"><span style="width:${Math.round(((r.numbers.length - left) / r.numbers.length) * 100)}%"></span></span>` : ""}
            <small>${left ? `残り${left}か所` : "すべて貼り終えました"}${first ? `・最初は ${esc(first.number)} ${esc(first.name)}` : ""}</small>
            ${placesVary(plan) && r.start ? `<small>${esc(r.start.label || "出発地点")} → ${r.end ? (samePoint(r.start, r.end) ? "出発地点に戻る" : esc(r.end.label || "終点")) : "どこで終えてもよい"}</small>` : ""}</span>
          <span class="chev" aria-hidden="true">›</span></button></li>`;
      }).join("")}
    </ul>
    <div class="row">
      <button class="btn outline" data-act="print">${k > 1 ? "全班を印刷・PDF" : "印刷・PDF"}</button>
      <button class="btn outline" data-act="shareAll">${k > 1 ? "全班の順番の一覧を送る" : "順番の一覧を送る"}</button>
      <button class="btn outline" data-act="setup">最初の設定に戻る（条件を変える）</button>
    </div>
    ${shareCard()}`;
}

function renderTeam(v) {
  const plan = state.plan;
  const i = Math.min(state.team, plan.routes.length - 1);
  const r = plan.routes[i];
  const k = plan.routes.length;
  const simple = isMember();
  setHeader(teamTitle(i, k), simple ? null : "plan");
  const boards = byNumber();
  const numbers = r.numbers.filter((n) => boards.has(n));
  const list = numbers.map((n) => boards.get(n));
  const q = routeQueue(numbers, state.done, state.marks);
  const next = q.next ? boards.get(q.next) : null;
  const pos = next ? numbers.indexOf(next.number) + 1 : 0;
  // まとめて案内: 次の掲示場から、まだ回っていないものを最大10か所（保留に戻るときは、保留したものを順に）
  const batch = (q.revisit ? q.held.slice(0, C.MAX_WAYPOINTS + 1) : batchFrom(numbers, pos - 1, state.done, state.marks, C.MAX_WAYPOINTS + 1)).map((n) => boards.get(n));
  const f = factorOf(plan);
  const mode = routeMode(plan, r);
  const rest = numbers.filter((n) => !state.done[n]);
  const min = estimateMinutes(r.distance, r.fromHere ? rest.length : r.numbers.length, mode, plan.workMin, f, routeSnow(plan, r));
  const end = routeEnd(plan, r);
  const room = state.room;
  const started = room?.starts?.[i];
  const est = historyEstimate(list, records);
  const lastHere = (n) => records[placeKey(boards.get(n))];
  const pastLine = (n) => {
    const h = lastHere(n);
    if (!h) return "";
    const last = h.notes.find((x) => !x.here);
    const bits = [h.avgSec ? `前回まで 約${fmtMinutes(h.avgSec)}` : "", last?.difficulty ? `難しさ${last.difficulty}/5` : "", ...(last?.conditions || []), last?.photos.length ? "写真あり" : ""].filter(Boolean);
    return bits.length ? `<p class="past">参考: ${bits.map(esc).join("・")}</p>` : "";
  };
  const markTag = (n) => {
    const m = state.marks[n];
    if (!m || state.done[n]) return "";
    return `<span class="mark ${m.status}">${MARKS[m.status]}${m.note ? `：${esc(m.note)}` : ""}</span>`;
  };
  const report = next && reporting === next.number ? `
    <form class="report" data-form="missing" data-n="${esc(next.number)}">
      <p class="label">見つからない理由</p>
      ${MISSING_REASONS.map((t, idx) => `<label class="check"><input type="radio" name="reason" value="${esc(t)}" ${idx === 0 ? "checked" : ""}> ${esc(t)}</label>`).join("")}
      <textarea name="note" maxlength="150" rows="2" placeholder="補足（任意）例: 電柱の裏も探したがなかった"></textarea>
      <div class="row">
        <button class="btn" type="submit">報告して次へ</button>
        <button class="btn outline" type="button" data-act="cancelReport">やめる</button>
      </div>
    </form>` : "";
  const doneN = list.length - rest.length;
  const shown = hideDone ? list.filter((b) => !state.done[b.number]) : list;
  v.innerHTML = `<div class="strip" style="--c:${teamColor(i)}">
      <div class="strip-top"><b>${simple ? `${esc(teamTitle(i, k))}　` : ""}貼った ${doneN} / ${list.length}</b><span>${next ? `次 <button class="go" data-act="toNext">${esc(next.number)} ${esc(next.name)}</button>` : "完了"}</span></div>
      <span class="bar" aria-hidden="true"><span style="width:${list.length ? Math.round((doneN / list.length) * 100) : 0}%"></span></span>
    </div>
    ${rest.length > 1 ? `<button class="btn outline wide replan" data-act="replan">残りの順番を、今いる場所から出し直す</button>` : ""}
    ${noticeBanner()}
    ${room && !started && rest.length && list.length === rest.length ? `<section class="card start">
      <button class="btn big ok" data-act="startTeam" data-i="${i}">出発する</button>
      ${simple ? "" : `<p class="hint">押すと、かかった時間の記録を始めます（押し忘れても、最初に「貼った」を押したときから数えます）。</p>`}
    </section>` : ""}
    <section class="card next" style="--c:${teamColor(i)}">
      ${next ? `
        <p class="label">${q.revisit ? "保留していた掲示場" : "次の掲示場"}（${pos} / ${list.length}）${membersText(i) ? `・${esc(membersText(i))}` : ""}</p>
        <h2>${esc(next.number)}　${esc(next.name)}</h2>
        ${next.address ? `<p class="muted">${esc(next.address)}</p>` : ""}
        ${markTag(next.number)}
        ${simple ? "" : pastLine(next.number)}
        <a class="btn big" data-start="${i}" href="${esc(navUrl(batch, mode))}" target="_blank" rel="noopener">${batch.length > 1 ? `まとめて案内（ここから${batch.length}か所）` : "Google マップで案内"}</a>
        ${room ? `<fieldset class="quick">
          <legend>掲示板のところで気づいたことがあれば、先に押してください（なくてもかまいません）</legend>
          <div class="chips">${CONDITIONS.map((c) => `<label class="chip"><input type="checkbox" name="quick" value="${esc(c)}" ${quick.n === next.number && quick.conds.has(c) ? "checked" : ""}><span>${esc(c)}</span></label>`).join("")}</div>
        </fieldset>` : ""}
        <div class="row">
          <button class="btn ok" data-act="done" data-n="${esc(next.number)}">貼った</button>
          <button class="btn outline" data-act="hold" data-n="${esc(next.number)}" ${q.revisit && q.held.length < 2 ? "disabled" : ""}>保留して次へ</button>
        </div>
        <div class="row">
          <button class="btn outline small" data-act="report" data-n="${esc(next.number)}">見つからない</button>
          ${batch.length > 1 && !simple ? `<a class="btn outline small" href="${esc(navUrl([next], mode))}" target="_blank" rel="noopener">この1か所だけ案内</a>` : ""}
        </div>
        ${report}`
      : `<h2>${q.missing.length ? `回り終えました（見つからない ${q.missing.length}か所）` : "この班はすべて貼り終えました"}</h2>
        ${end ? `<a class="btn wide" href="${esc(navUrl([end], mode))}" target="_blank" rel="noopener">${samePoint(end, routeStart(plan, r)) ? "出発地点へ戻る" : "終点へ向かう"}案内</a>` : ""}
        <p class="hint">お疲れさまでした。落ち着いたら、下の一覧の「記録」から、掲示板の写真や掲示板の状況を残してください。次の選挙の参考になります。</p>`}
    </section>
    ${simple ? "" : `<p class="muted small">${list.length}か所・${r.fromHere ? "現在地から残り" : ""}${formatRoadKm(r.distance, f)}・${formatDuration(min)}・貼った ${list.length - rest.length}か所${q.held.length ? `・保留 ${q.held.length}` : ""}${q.missing.length ? `・見つからない ${q.missing.length}` : ""}</p>
    ${started ? `<p class="muted small">出発 ${fmtTime(started)}・${rest.length ? `経過 ${fmtMinutes((Date.now() - started) / 1000)}` : `かかった時間 ${fmtMinutes((Math.max(...numbers.map((n) => state.done[n] || 0)) - started) / 1000)}`}</p>` : ""}
    ${est.known ? `<p class="muted small">前回までの実績から: 記録のある${est.known}か所で約${fmtMinutes(est.sec)}（1か所あたり約${fmtMinutes(est.perBoard)}・移動を含む）</p>` : ""}`}
    <div class="listbar">
      <h2 class="listhead">順番の一覧</h2>
      <div class="seg mini" role="radiogroup" aria-label="一覧に出す掲示場">
        <label><input type="radio" name="hideDone" value="0" ${hideDone ? "" : "checked"}><span>すべて ${list.length}</span></label>
        <label><input type="radio" name="hideDone" value="1" ${hideDone ? "checked" : ""}><span>残り ${rest.length}</span></label>
      </div>
    </div>
    ${simple ? "" : `<p class="hint">ふだんは上の「まとめて案内」を使います。途中から案内したいときは各行の「ここから」、1か所だけなら「案内」を押してください。</p>`}
    ${hideDone && !shown.length ? `<p class="center muted">残りはありません。</p>` : ""}
    <ol class="stops">
      ${shown.map((b) => {
        const idx = numbers.indexOf(b.number);
        const n = b.number, done = !!state.done[n], m = !done && state.marks[n];
        return `
        <li id="stop-${idx}" class="${done ? "done" : ""} ${m ? `marked ${m.status}` : ""} ${b === next ? "current" : ""}">
          <label>
            <input type="checkbox" data-n="${esc(n)}" ${done ? "checked" : ""} aria-label="${esc(n)} を貼った">
            <span class="num" style="--c:${teamColor(i)}">${idx + 1}</span>
            <span class="sname"><b>${esc(n)}　${esc(b.name)}</b>${b.address ? `<small>${esc(b.address)}</small>` : ""}${markTag(n)}${done ? `<small>${fmtTime(state.done[n])} 貼った${room?.took?.[n] != null ? `・${fmtMinutes(room.took[n])}` : ""}${lastHere(n)?.notes.some((x) => x.here) ? "・記録あり" : ""}</small>` : ""}</span>
          </label>
          <span class="golinks">
            ${m ? `<button class="go" data-act="unmark" data-n="${esc(n)}">戻す</button>` : ""}
            <button class="go" data-act="note" data-n="${esc(n)}">記録</button>
            ${done || simple ? "" : `<a class="go" href="${esc(navUrl(batchFrom(numbers, idx, state.done, state.marks, C.MAX_WAYPOINTS + 1).map((x) => boards.get(x)), mode))}" target="_blank" rel="noopener" aria-label="${esc(b.name)} から先をまとめて案内">ここから</a>`}
            <a class="go" href="${esc(navUrl([b], mode))}" target="_blank" rel="noopener" aria-label="${esc(b.name)} だけ案内">案内</a>
          </span>
        </li>`;
      }).join("")}
    </ol>
    ${simple ? `<p class="hint center">運転中は操作しないでください。停車してから、または同乗者が操作してください。</p>` : `<div class="row">
      ${room ? sendButtons("team", i, "この班のURLをLINEで送る") : `<button class="btn" data-act="issueTeam">この班のURLを発行して送る</button>`}
    </div>
    <div class="row">
      <button class="btn outline small" data-act="print" data-i="${i}">この班を印刷・PDF</button>
      <button class="btn outline small" data-act="share">順番の一覧を送る</button>
    </div>
    <p class="hint">運転中は操作しないでください。停車してから、または同乗者が操作してください。写真や掲示板の状況は、落ち着いてから各行の「記録」で入れられます。</p>`}`;
}

/** 全体の状況（見るだけ）。班員が、ほかの班の進み具合を見る画面。 */
function renderStatus(v) {
  setHeader("全体の状況", "team");
  const plan = state.plan;
  if (!plan) { go("setup"); return; }
  const prog = teamProgress(plan, state.done, state.marks);
  const k = plan.routes.length;
  const total = prog.reduce((s, p) => s + p.total, 0), done = prog.reduce((s, p) => s + p.done, 0);
  const pct = (d, t) => (t ? Math.round((d / t) * 100) : 0);
  v.innerHTML = `${noticeBanner()}
    <section class="card">
      <p class="big-progress"><b>${done}</b> / ${total}か所 貼りました（${pct(done, total)}%）</p>
      <div class="bar"><span style="width:${pct(done, total)}%"></span></div>
      <p class="hint">自動で新しくなります。${state.room?.checkedAt ? `最終確認 ${fmtTime(state.room.checkedAt)}` : ""}</p>
    </section>
    <ul class="status-teams">
      ${prog.map((p, i) => `<li class="card${i === state.team ? " mine" : ""}" style="--c:${teamColor(i)}">
        <div class="at-head"><span class="dot"></span><b>${esc(teamTitle(i, k))}</b>${i === state.team && isMember() ? '<span class="mode-tag">自分の班</span>' : ""}<small class="muted">${p.done} / ${p.total}か所</small></div>
        <div class="bar"><span style="width:${pct(p.done, p.total)}%"></span></div>
        <p class="small muted">${p.done === p.total ? '<span class="good">すべて貼り終えました</span>' : p.last ? `最後に貼ったのは ${fmtTime(p.last)}` : "まだ貼っていません"}${p.missing ? `・見つからない ${p.missing}` : ""}${p.hold ? `・保留 ${p.hold}` : ""}</p>
      </li>`).join("")}
    </ul>`;
}

function renderPick(v) {
  const label = labelOf(pickTarget);
  setHeader(`${label}を選ぶ`, "setup");
  v.innerHTML = `
    <section class="card pickpanel">
      <p>${pickPoint ? `選んだ地点: ${fmtLatLon(pickPoint)}` : `地図を押して、${label}を選んでください。`}</p>
      <div class="row">
        <button class="btn" data-act="pickOk" ${pickPoint ? "" : "disabled"}>ここを${label}にする</button>
        <button class="btn outline" data-act="setup">やめる</button>
      </div>
    </section>`;
}

// ---------- 地図 ----------
let map = null, layer = null;

function ensureMap() {
  if (map || !window.L) return map;
  map = L.map("map", { preferCanvas: true });
  const opts = {
    maxZoom: 18,
    attribution: '出典: <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>'
      + ' | 道路: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  };
  const pale = L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", opts).addTo(map);
  const std = L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png", opts);
  L.control.layers({ 淡色地図: pale, 標準地図: std }, null, { position: "topright" }).addTo(map);
  layer = L.layerGroup().addTo(map);
  map.on("click", (e) => {
    if (view !== "pick") return;
    pickPoint = { lat: +e.latlng.lat.toFixed(6), lon: +e.latlng.lng.toFixed(6) };
    render();
  });
  return map;
}

// 班の画面の地図の「全体」「次の場所」切り替え
const FocusControl = window.L ? L.Control.extend({
  options: { position: "bottomleft" },
  onAdd() {
    const div = L.DomUtil.create("div", "leaflet-bar focusctl");
    div.innerHTML = '<button type="button" data-focus="all">全体</button><button type="button" data-focus="next">次の場所</button>';
    L.DomEvent.disableClickPropagation(div);
    div.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-focus]");
      if (!b) return;
      mapFocus = b.dataset.focus;
      updateMap();
    });
    return div;
  },
}) : null;
const focusControl = FocusControl ? new FocusControl() : { remove() {}, addTo() {}, getContainer() { return null; } };

const pointIcon = (text) => L.divIcon({ className: "", html: `<div class="pin start">${text}</div>`, iconSize: [32, 32] });
const startIcon = () => pointIcon("出");
const endIcon = () => pointIcon("終");

function updateMap() {
  const show = ["plan", "team", "pick", "status"].includes(view);
  $("#mapwrap").hidden = !show;
  if (!show) return;
  if (!ensureMap()) { $("#mapwrap").hidden = true; return; }
  layer.clearLayers();
  if (boundary) L.polygon(boundary.map((r) => r.map(([la, lo]) => [la, lo])), { color: "#444", weight: 2, dashArray: "6 6", fill: false, interactive: false }).addTo(layer);
  const pts = [];
  const plan = state.plan;
  const boards = byNumber();
  if (view === "pick") {
    // 選んでいないほうの地点も、目印として出す
    const isStart = pickTarget.endsWith("start");
    const other = isStart ? state.end : state.start;
    if (other) L.marker([other.lat, other.lon], { icon: isStart ? endIcon() : startIcon(), opacity: 0.6, interactive: false }).addTo(layer);
    if (pickPoint) L.marker([pickPoint.lat, pickPoint.lon], { icon: isStart ? startIcon() : endIcon() }).addTo(layer);
    for (const b of state.list?.boards || []) {
      L.circleMarker([b.lat, b.lon], { radius: 4, color: "#555", weight: 1, fillOpacity: 0.6, interactive: false }).addTo(layer);
    }
    const around = pickPoint || getPlace(pickTarget) || state.start;
    map.invalidateSize();
    if (around) map.setView([around.lat, around.lon], Math.max(map.getZoom() || 0, 15));
    else if (state.list?.boards.length) map.fitBounds(state.list.boards.map((b) => [b.lat, b.lon]), { padding: [20, 20] });
    else map.setView(CITY.center, CITY.zoom);
    return;
  }
  const routes = view === "team" ? [state.team] : plan.routes.map((_, i) => i);
  let focusPt = null;
  focusControl.remove();
  if (view === "team") focusControl.addTo(map);
  for (const i of routes) {
    const r = plan.routes[i];
    if (!r) continue;
    const list = r.numbers.map((n) => boards.get(n)).filter(Boolean);
    const end = routeEnd(plan, r);
    const line = r.path || [routeStart(plan, r), ...list, ...(end ? [end] : [])].map((p) => [p.lat, p.lon]);
    L.polyline(line, { color: teamColor(i), weight: plan.roads ? 4 : 3, opacity: 0.75 }).addTo(layer);
    const numbered = view === "team" && list.length <= 400;
    const nextN = view === "team" ? routeQueue(r.numbers, state.done, state.marks).next : null;
    list.forEach((b, idx) => {
      const done = !!state.done[b.number];
      const mk = !done && state.marks[b.number]?.status;
      const m = numbered
        ? L.marker([b.lat, b.lon], { zIndexOffset: b.number === nextN ? 2000 : done ? -500 : 0, icon: L.divIcon({ className: "", html: `<div class="pin${done ? " done" : ""}${mk ? ` ${mk}` : ""}${b.number === nextN ? " next" : ""}" style="--c:${teamColor(i)}">${idx + 1}</div>`, iconSize: [26, 26] }) })
        : L.circleMarker([b.lat, b.lon], { radius: 5, color: "#fff", weight: 1, fillColor: done ? "#999" : teamColor(i), fillOpacity: 0.95 });
      m.bindPopup(`<b>${idx + 1}. ${esc(b.number)} ${esc(b.name)}</b>${b.address ? `<br>${esc(b.address)}` : ""}<br><a href="${esc(navUrl([b], routeMode(plan, r)))}" target="_blank" rel="noopener">Google マップで案内</a>`);
      m.addTo(layer);
      pts.push([b.lat, b.lon]);
      if (b.number === nextN) focusPt = [b.lat, b.lon];
    });
  }
  // 出発地点・終点の印（同じ地点は1つだけ）
  const marked = new Set();
  const mark = (p, icon, z) => {
    const key = `${p.lat},${p.lon},${z}`;
    if (marked.has(key)) return;
    marked.add(key);
    L.marker([p.lat, p.lon], { icon, zIndexOffset: z }).addTo(layer);
    pts.push([p.lat, p.lon]);
  };
  for (const i of routes) {
    const r = plan.routes[i];
    if (!r) continue;
    const start = routeStart(plan, r), end = routeEnd(plan, r);
    mark(start, startIcon(), 1000);
    if (end && !samePoint(start, end)) mark(end, endIcon(), 900);
  }
  map.invalidateSize();
  if (view === "team" && mapFocus === "next" && focusPt) map.setView(focusPt, 16);
  else map.fitBounds(pts, { padding: [24, 24], maxZoom: 17 });
  focusControl.getContainer()?.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.focus === mapFocus)));
}

// ---------- 計算 ----------
function solve(request) {
  const inPage = () => import("./solve.js").then((m) => m.solve(request));
  let worker;
  try {
    worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  } catch {
    return inPage();
  }
  return new Promise((resolve, reject) => {
    worker.onmessage = (e) => {
      worker.terminate();
      if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data.result);
    };
    worker.onerror = (e) => {
      e.preventDefault?.();
      worker.terminate();
      inPage().then(resolve, reject); // module worker が使えないブラウザでは画面の中で計算する
    };
    worker.postMessage(request);
  });
}

/** 道に沿って計算し、道路データを読めなければ直線距離で計算し直す。 */
async function solveWithFallback(request) {
  if (!request.roads) return solve(request);
  try {
    return await solve(request);
  } catch (err) {
    toast(`道路データで計算できなかったので、直線距離で計算しました（${err.message}）。`);
    return solve({ ...request, roads: false });
  }
}

async function solveAll() {
  if (state.room && !state.room.adminKey) {
    if (!confirm("共有中のルートから外れて、この端末だけで計算し直します。よろしいですか？（共有のルートを変えるのは、管理用のリンクで開いた人です）")) return;
    state.room = null;
  }
  const { list, start, settings } = state;
  // 終点: 戻るなら出発地点（end を渡さない）、終点を決めたならその地点、どこでもよいなら null
  const endPoint = !settings.returnToStart && settings.endFixed ? state.end : null;
  const stops = settings.skipDone ? list.boards.filter((b) => !state.done[b.number]) : list.boards;
  if (!stops.length) return toast("回る掲示場がありません（すべて貼り終えています）。");
  const teams = Math.max(1, Math.min(MAX_TEAMS, Math.floor(settings.teams) || 1));
  // 班ごとに出発地点・終点を変えたときは、班ごとの地点で分ける
  const depots = teams > 1 && hasTeamPlaces(teams) ? Array.from({ length: teams }, (_, i) => teamDepot(i)) : null;
  setBusy(settings.roads ? "道路データを読み込んで、ルートを計算しています…" : BUSY_TEXT);
  try {
    const result = await solveWithFallback({
      start, stops, mode: settings.mode, snow: settings.snow, roads: settings.roads,
      options: {
        returnToStart: settings.returnToStart, teams, timeLimitMs: 2500, workMin: settings.workMin,
        ...(settings.returnToStart ? {} : { end: endPoint }),
        ...(depots ? { teamDepots: depots } : {}),
        stopCost: stopCostMeters(settings.mode, settings.workMin, settings.roads ? 1 : ROAD_FACTOR),
      },
    });
    const roads = !!result.routes[0]?.path;
    state.plan = {
      createdAt: Date.now(),
      start, end: endPoint, mode: settings.mode, snow: settings.snow, workMin: settings.workMin, returnToStart: settings.returnToStart, roads,
      exact: result.exact,
      baseline: result.routes.length === 1 ? result.listOrderDistance : null,
      unsnapped: (result.unsnapped || []).map((i) => stops[i].number),
      startUnsnapped: !!result.startUnsnapped,
      routes: result.routes.map((r, i) => ({
        numbers: r.order.map((j) => stops[j].number), distance: r.distance, path: r.path || null,
        ...(depots ? { start: depots[i].start, end: depots[i].end, mode: depots[i].mode, snow: depots[i].snow, load: depots[i].load } : {}),
      })),
    };
    state.team = 0;
    persist();
    view = "plan";
    if (state.room?.adminKey && confirm("共有中のルートも、この計算結果に置き換えますか？（貼った記録はそのまま残ります）")) await pushSnapshot();
  } catch (err) {
    toast(`計算できませんでした: ${err.message}`);
  } finally {
    setBusy(null);
    render();
  }
}

async function replanTeam() {
  const plan = state.plan;
  const r = plan.routes[state.team];
  const boards = byNumber();
  const rest = remaining(r.numbers, state.done).map((n) => boards.get(n)).filter(Boolean);
  if (rest.length < 2) return;
  setBusy("現在地を調べています…");
  let here;
  try {
    here = await currentPosition();
  } catch (err) {
    setBusy(null);
    return toast(err.message);
  }
  setBusy(BUSY_TEXT);
  try {
    const end = routeEnd(plan, r);
    const result = await solveWithFallback({ start: here, stops: rest, mode: routeMode(plan, r), snow: routeSnow(plan, r), roads: plan.roads, options: { end, timeLimitMs: 2500 } });
    const route = result.routes[0];
    const order = route.order.map((i) => rest[i]);
    const doneOnes = r.numbers.filter((n) => state.done[n]);
    r.numbers = [...doneOnes, ...order.map((b) => b.number)];
    // ここからの残りの道のり。線も現在地から引く（直線で計算したときも、出発地点からではなく現在地から）
    // 道路データで計算できず直線になったときは、道のりの目安（直線×係数）にそろえる
    r.distance = route.distance * (plan.roads && !route.path ? ROAD_FACTOR : 1);
    r.fromHere = true;
    r.path = route.path || [here, ...order, ...(end ? [end] : [])].map((p) => [p.lat, p.lon]);
    persist();
    toast("残りの順番を、現在地から引き直しました。");
  } catch (err) {
    toast(`計算できませんでした: ${err.message}`);
  } finally {
    setBusy(null);
    render();
  }
}

function currentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("この端末では現在地を使えません。"));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: +p.coords.latitude.toFixed(6), lon: +p.coords.longitude.toFixed(6) }),
      (e) => reject(new Error(e.code === 1 ? "現在地の利用が許可されていません。ブラウザの設定を確かめてください。" : "現在地を取得できませんでした。")),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  });
}

// ---------- 取り込み ----------
function confirmReplace() {
  if (!state.list) return true;
  const dc = doneCount();
  return confirm(`今の一覧（${state.list.boards.length}か所${dc ? `・貼った記録${dc}か所` : ""}）と探したルートを置き換えます。よろしいですか？`);
}

function applyList(name, boards, report) {
  state.list = { name, boards };
  state.plan = null;
  state.done = {};
  state.team = 0;
  importReport = report;
  persist();
}

async function readCsv(file) {
  try {
    const table = C.readTable(await file.arrayBuffer());
    const mapping = C.autoMapping(table.headers, table.rows);
    importDraft = { name: file.name.replace(/\.csv$/i, ""), table, mapping };
    go("import");
  } catch (err) {
    toast(err instanceof C.CSVImportError ? err.message : "CSV を読めませんでした。");
  }
}

function doImport() {
  const { name, table, mapping } = importDraft;
  const { boards, issues, outsideJapan } = C.buildBoards(table, mapping);
  if (!boards.length) return toast("取り込める行がありませんでした。列の割り当てを確かめてください。");
  if (!confirmReplace()) return;
  applyList(name, boards, { count: boards.length, issues, outsideJapan });
  importDraft = null;
  go("setup");
}

/**
 * 同梱の小諸市の掲示場一覧を入れる。ask が false なら確かめずに入れる（一覧がまだないときの最初の表示）。
 */
async function applyKomoroList({ ask = true } = {}) {
  if (ask && !confirmReplace()) return;
  try {
    const res = await fetch(KOMORO_LIST.url);
    if (!res.ok) throw new Error(String(res.status));
    const table = C.readTable(await res.arrayBuffer());
    const { boards } = C.buildBoards(table, C.autoMapping(table.headers, table.rows));
    if (!boards.length) throw new Error("empty");
    applyList(KOMORO_LIST.name, boards, null);
    persist();
    toast(`小諸市の掲示場 ${boards.length}か所を入れました。`);
  } catch {
    toast("小諸市の掲示場の一覧を読めませんでした。");
  }
  render();
}

// ---------- 送る ----------
function teamText(i) {
  const plan = state.plan;
  const r = plan.routes[i];
  const boards = byNumber();
  return routeText({
    title: teamTitle(i, plan.routes.length),
    boards: r.numbers.map((n) => boards.get(n)).filter(Boolean),
    distance: r.distance,
    minutes: estimateMinutes(r.distance, r.fromHere ? remaining(r.numbers, state.done).length : r.numbers.length, routeMode(plan, r), plan.workMin, factorOf(plan), routeSnow(plan, r)),
    done: state.done,
    factor: factorOf(plan),
  });
}

async function shareText(text) {
  if (navigator.share) {
    try { await navigator.share({ text }); return; } catch (err) { if (err?.name === "AbortError") return; }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast("順番をコピーしました。メッセージに貼り付けて送れます。");
  } catch {
    toast("コピーできませんでした。");
  }
}

// ---------- 操作 ----------
function setPlace(target, p) {
  const t = teamTarget(target);
  if (t) {
    state.teamPlaces[t.i] = { ...state.teamPlaces[t.i], [t.which]: p };
    editingTeam = null;
  } else state[target] = p;
  results[target] = [];
  persist();
}

function setDone(number, on) {
  if (on) { state.done[number] = Date.now(); delete state.marks[number]; }
  else delete state.done[number];
  persist();
  if (state.room) {
    pending[number] = { kind: "done", on };
    flushPending();
  }
}

/** 貼った以外の報告（status: "missing" 見つからない / "hold" 保留 / null 取り消し）。 */
function setMark(number, status, note = "") {
  if (status) state.marks[number] = { status, note: cleanNote(note), at: Date.now(), team: sharedTeamOf(number) };
  else delete state.marks[number];
  persist();
  if (state.room) {
    pending[number] = { kind: "mark", status, note: cleanNote(note) };
    flushPending();
  }
}

// ---------- 進捗の共有 ----------
const sharedTeamOf = (number) => state.plan?.routes.findIndex((r) => r.numbers.includes(number));

/** 届いていない貼った記録を、サーバーへ送る（届かなければ、次の確認のときに送り直す）。 */
async function flushPending() {
  const room = state.room;
  for (const [number, op] of Object.entries(pending)) {
    try {
      const team = sharedTeamOf(number);
      const res = op.kind === "done" ? await sendDone(room.id, number, op.on, team) : await sendMark(room.id, number, op.status, op.note, team);
      if (pending[number] === op) delete pending[number];
      applyServerDone(res.done, res.by, res.marks);
      if (applyTiming(res)) { persist(); if (["team", "admin"].includes(view) && !reporting) render(); }
    } catch (err) {
      if (!flushPending.warned) toast(`貼った記録を送れませんでした。つながったら送り直します（${err.message}）`);
      flushPending.warned = true;
      return;
    }
  }
  flushPending.warned = false;
}

/** サーバーの記録（貼った・報告）に、まだ届いていない分を重ねて、この端末の記録にする。 */
function applyServerDone(done, by, marks) {
  const next = { ...done };
  const nextMarks = marks ? { ...marks } : { ...state.marks };
  for (const [n, op] of Object.entries(pending)) {
    if (op.kind === "done") {
      if (op.on) { next[n] ??= Date.now(); delete nextMarks[n]; } else delete next[n];
    } else if (op.status) nextMarks[n] = { ...state.marks[n], status: op.status, note: op.note };
    else delete nextMarks[n];
  }
  const key = (o) => JSON.stringify(Object.keys(o).sort().map((n) => [n, o[n]?.status, o[n]?.note]));
  const changed = key(next) !== key(state.done) || key(nextMarks) !== key(state.marks);
  state.done = next;
  state.marks = nextMarks;
  if (by) state.room.by = by;
  persist();
  return changed;
}

const snapshotOf = () => ({ list: state.list, plan: state.plan, history: state.history });

/** 出発の時刻と、掲示場ごとのかかった時間を取り込む（変わったら true）。 */
function applyTiming(res) {
  const room = state.room;
  if (!room || (!res.starts && !res.took)) return false;
  const before = JSON.stringify([room.starts, room.took]);
  if (res.starts) room.starts = res.starts;
  if (res.took) room.took = res.took;
  return JSON.stringify([room.starts, room.took]) !== before;
}

/** 班が出発した（かかった時間の記録を始める）。 */
async function startTeam(i, quiet = false) {
  const room = state.room;
  if (!room || room.starts?.[i]) return;
  room.starts = { ...room.starts, [i]: Date.now() };
  persist();
  if (!quiet) { toast("出発しました。かかった時間を記録します。"); render(); }
  try { applyTiming(await sendStart(room.id, i)); persist(); } catch { /* 届かなくても、最初に貼ったときから数える */ }
}

/** 場所ごとの記録と前回までの実績を読む（1分に1回まで。force で読み直す）。 */
async function loadHistory(force = false) {
  const boards = state.list?.boards;
  if (!boards?.length || (!force && Date.now() - (loadHistory.at || 0) < 60_000)) return;
  loadHistory.at = Date.now();
  try {
    const res = await fetchHistory(boards.map(placeKey), state.room?.id, state.history);
    const changed = JSON.stringify(res.history) !== JSON.stringify(records);
    records = res.history || {};
    const typing = document.activeElement?.matches?.("input, textarea") || reporting;
    if (changed && !typing && ["plan", "team"].includes(view)) render();
  } catch { /* 圏外などは、次に読む */ }
}

/** 写真を縮めて（長い辺 1280px の JPEG）、送れる形にする。 */
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = reject; im.src = url; });
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    let blob = null;
    for (const q of [0.75, 0.6, 0.45, 0.3]) {
      blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", q));
      if (blob && blob.size <= PHOTO_LIMITS.bytes * 0.95) break;
    }
    if (!blob || blob.size > PHOTO_LIMITS.bytes) throw new Error("写真が大きすぎます");
    const data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(",")[1]); fr.readAsDataURL(blob); });
    return { mime: "image/jpeg", data, url: URL.createObjectURL(blob) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function showNotePhotos() {
  const box = document.getElementById("notephotos");
  if (!box) return;
  box.innerHTML = notePhotos.map((ph, k) => `<span class="thumb"><img src="${ph.url}" alt="選んだ写真${k + 1}"><button type="button" class="go" data-act="dropPhoto" data-k="${k}">外す</button></span>`).join("")
    || `<span class="muted small">まだ選んでいません</span>`;
}

/** 印刷用の画面（A4 縦・1班ずつ。地図と、ペンで書き込める表）。印刷の画面で「PDFに保存」を選べば PDF になる。 */
function renderPrint(v) {
  setHeader("印刷・PDF", "plan");
  const plan = state.plan, room = state.room;
  if (!plan) { go("setup"); return; }
  const k = plan.routes.length;
  const boards = byNumber();
  const f = factorOf(plan);
  const teams = printTeam == null || printTeam >= k ? plan.routes.map((_, i) => i) : [printTeam];
  const placeName = (p, fallback) => esc(p?.label || fallback);
  v.innerHTML = `
    <section class="card noprint">
      <h2>印刷・PDF</h2>
      <label class="field">印刷する班
        <select name="printTeam">
          ${k > 1 ? `<option value="">全班（${k}班・1班ずつ別の紙）</option>` : ""}
          ${plan.routes.map((_, i) => `<option value="${i}" ${printTeam === i ? "selected" : ""}>${esc(teamTitle(i, k))}</option>`).join("")}
        </select>
      </label>
      <button class="btn big" data-act="doPrint">印刷する・PDFに保存</button>
      <p class="hint" id="printStatus">地図を読み込んでいます…</p>
      <p class="hint">A4 縦で印刷します。印刷の画面で、プリンターの代わりに「PDFに保存」を選ぶと PDF になります（スマホは共有ボタンから「プリント」）。紙に書いた「貼った時刻」や「見つからない」は、あとで管理する人がアプリに入れてください。</p>
    </section>
    <div class="print-pages">
      ${teams.map((i) => {
        const r = plan.routes[i];
        const list = r.numbers.map((n) => boards.get(n)).filter(Boolean);
        const mode = routeMode(plan, r);
        const min = estimateMinutes(r.distance, r.numbers.length, mode, plan.workMin, f, routeSnow(plan, r));
        const start = routeStart(plan, r), end = routeEnd(plan, r);
        const who = membersText(i) || (room?.leaders?.[i] ? `運転手 ${room.leaders[i]}` : "");
        return `<section class="ppage${room ? " has-qr" : ""}" style="--c:${teamColor(i)}">
          ${room ? `<div class="pqr">${qrOf(teamUrl(location.href, room.id, i))}<small>スマホで読むと<br>この班の画面が開きます</small></div>` : ""}
          <header class="phead">
            <h1><span class="pdot"></span>${esc(teamTitle(i, k))}<small>${esc(room?.name || "ポスター貼り")}</small></h1>
            <p>${who ? esc(who) : "運転手 ＿＿＿＿＿＿／貼る係 ＿＿＿＿＿＿"}　／　貼った日 ＿＿月＿＿日</p>
            <p>出発: ${placeName(start, "出発地点")}　→　${end ? (samePoint(end, start) ? "出発地点に戻る" : `終わり: ${placeName(end, "終点")}`) : "最後の掲示場で終わり"}</p>
            <p><b>${list.length}か所</b>・道のり ${formatRoadKm(r.distance, f)}・目安 ${formatDuration(min)}（${MODES[mode]?.label}${routeSnow(plan, r) !== "expert" ? `・雪道${SNOW_LEVELS[routeSnow(plan, r)]?.label}` : ""}・1か所${plan.workMin}分）</p>
          </header>
          <div class="pmap" id="pmap-${i}"></div>
          <table class="ptable">
            <thead><tr><th class="c-ok">済</th><th class="c-no">順</th><th class="c-num">番号</th><th>掲示場名・場所</th><th class="c-time">貼った時刻</th><th class="c-st">見つからない・保留</th><th class="c-diff">難しさ</th><th class="c-memo">メモ</th></tr></thead>
            <tbody>${list.map((b, idx) => {
              const d = state.done[b.number];
              return `<tr>
                <td class="c-ok">${d ? "✔" : "☐"}</td>
                <td class="c-no"><span class="pnum">${idx + 1}</span></td>
                <td class="c-num">${esc(b.number)}</td>
                <td><b>${esc(b.name)}</b>${b.address ? `<small>${esc(b.address)}</small>` : ""}</td>
                <td class="c-time">${d ? fmtTime(d) : "　：　"}</td>
                <td class="c-st">☐見つからない<br>☐保留</td>
                <td class="c-diff">1 2 3 4 5</td>
                <td class="c-memo"></td>
              </tr>`;
            }).join("")}</tbody>
          </table>
          <footer class="pfoot">
            <p>出発 ＿＿：＿＿　帰着 ＿＿：＿＿　　連絡先 ＿＿＿＿＿＿＿＿＿＿＿＿</p>
            <p>難しさ: 1 とても簡単・2 簡単・3 普通・4 難しい・5 とても難しい（○で囲む）。運転中は地図や紙を見ないでください。終わったら、この紙を管理する人に渡してください。</p>
          </footer>
        </section>`;
      }).join("")}
    </div>`;
  drawPrintMaps(teams);
}

/** 印刷用の地図を描き、地図の画像を読み終えたら知らせる。 */
function drawPrintMaps(teams) {
  if (!window.L) { setPrintStatus("地図を読めませんでした（表だけ印刷できます）。"); return; }
  const plan = state.plan, boards = byNumber();
  let waiting = teams.length;
  const finished = () => { if (--waiting <= 0) setPrintStatus("準備ができました。「印刷する・PDFに保存」を押してください。"); };
  for (const i of teams) {
    const r = plan.routes[i];
    const el = document.getElementById(`pmap-${i}`);
    if (!el || !r) { finished(); continue; }
    const m = L.map(el, { zoomControl: false, attributionControl: true, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false, fadeAnimation: false, zoomAnimation: false, zoomSnap: 0.25 });
    printMaps.push(m);
    const tiles = L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "国土地理院 | 道路 © OpenStreetMap contributors" }).addTo(m);
    const list = r.numbers.map((n) => boards.get(n)).filter(Boolean);
    const start = routeStart(plan, r), end = routeEnd(plan, r);
    const line = r.path || [start, ...list, ...(end ? [end] : [])].map((p) => [p.lat, p.lon]);
    L.polyline(line, { color: teamColor(i), weight: 4, opacity: 0.8 }).addTo(m);
    list.forEach((b, idx) => L.marker([b.lat, b.lon], { icon: L.divIcon({ className: "", html: `<div class="pin ppin" style="--c:${teamColor(i)}">${idx + 1}</div>`, iconSize: [22, 22] }) }).addTo(m));
    L.marker([start.lat, start.lon], { icon: startIcon(), zIndexOffset: 1000 }).addTo(m);
    if (end && !samePoint(start, end)) L.marker([end.lat, end.lon], { icon: endIcon(), zIndexOffset: 900 }).addTo(m);
    let done = false;
    const once = () => { if (!done) { done = true; finished(); } };
    tiles.once("load", once);
    setTimeout(once, 10000); // 読めない画像があっても、10秒で印刷できるようにする
    m.fitBounds([...list.map((b) => [b.lat, b.lon]), [start.lat, start.lon]], { padding: [18, 18], maxZoom: 16 });
  }
}

function setPrintStatus(text) {
  const el = document.getElementById("printStatus");
  if (el) el.textContent = text;
}

/** 掲示場の記録（写真・掲示板の状況・かかった時間）を入れる画面。 */
function renderNote(v) {
  setHeader("記録", "team");
  const plan = state.plan, room = state.room;
  const boards = byNumber();
  const b = boards.get(noteNumber);
  if (!plan || !b) { go(plan ? "team" : "setup"); return; }
  const n = b.number;
  const i = sharedTeamOf(n);
  const k = plan.routes.length;
  const took = room?.took?.[n];
  const m = !state.done[n] && state.marks[n];
  const h = records[placeKey(b)];
  const status = state.done[n]
    ? `${fmtTime(state.done[n])} に貼りました${took != null ? `（前の記録から ${fmtMinutes(took)}・移動を含む）` : ""}`
    : m ? `${MARKS[m.status]}${m.note ? `：${esc(m.note)}` : ""}` : "まだ貼っていません";
  v.innerHTML = `${noticeBanner()}
    <section class="card" style="--c:${teamColor(Math.max(i, 0))}">
      <p class="label">${i >= 0 ? esc(teamTitle(i, k)) : ""}</p>
      <h2>${esc(n)}　${esc(b.name)}</h2>
      ${b.address ? `<p class="muted">${esc(b.address)}</p>` : ""}
      <p>${status}</p>
    </section>
    ${!room ? `<section class="card"><p class="hint">記録はデータベースに保存して、次の選挙の参考にします。先に班のURLを発行してください。</p>
      <button class="btn wide" data-act="issueTeam">URLを発行する</button></section>` : `
    <form class="card noteform" data-form="note" data-n="${esc(n)}">
      <h2>記録を入れる</h2>
      <p class="label">掲示板の写真（${PHOTO_LIMITS.perNote}枚まで）</p>
      <div class="thumbs" id="notephotos"></div>
      <label class="btn outline wide filebtn">写真を撮る・選ぶ<input type="file" name="photo" accept="image/*" multiple hidden></label>
      <p class="label">掲示板の状況</p>
      <div class="chips">${CONDITIONS.map((c) => `<label class="chip"><input type="checkbox" name="cond" value="${esc(c)}"><span>${esc(c)}</span></label>`).join("")}</div>
      <p class="label" id="diffLabel">貼る難しさ（5段階）</p>
      <div class="seg diff" role="radiogroup" aria-labelledby="diffLabel">${DIFFICULTY.map((t, k) => `<label><input type="radio" name="difficulty" value="${k + 1}"><span><b>${k + 1}</b><small>${t}</small></span></label>`).join("")}</div>
      <p class="hint">1 とても簡単 〜 5 とても難しい。見つけやすさ・近づきやすさ・足元なども含めて選んでください。</p>
      <label class="label" for="noteText">メモ</label>
      <textarea id="noteText" name="noteText" maxlength="200" rows="3" placeholder="例: 除雪の山の裏にある。車は向かいの空き地に停められる。"></textarea>
      <button class="btn wide" type="submit">記録を保存</button>
      <p class="hint">記録は位置ごとに残り、次の選挙でこの場所を回るときに「参考」として出ます。</p>
    </form>`}
    <section class="card">
      <h2>これまでの記録</h2>
      ${h?.avgSec ? `<p class="small">前回までの実績: 前の掲示場から 約${fmtMinutes(h.avgSec)}（${h.n}回の平均・移動を含む）</p>` : ""}
      ${h?.notes.length ? `<ul class="notes">${h.notes.map((x) => `<li>
        <p class="small"><b>${new Date(x.at).toLocaleDateString("ja-JP")} ${fmtTime(x.at)}</b>${x.here ? `<span class="mode-tag">今回</span>${x.team != null ? `・${esc(teamTitle(x.team, k))}` : ""}` : ""}${x.number && x.number !== n ? `・当時の番号 ${esc(x.number)}` : ""}</p>
        ${x.conditions.length ? `<p>${x.conditions.map((c) => `<span class="mark hold">${esc(c)}</span>`).join(" ")}</p>` : ""}
        ${x.difficulty ? `<p class="small">貼る難しさ: ${fmtDifficulty(x.difficulty)}</p>` : ""}
        ${x.note ? `<p class="small">${esc(x.note)}</p>` : ""}
        ${x.photos.length ? `<div class="thumbs">${x.photos.map((id) => `<a href="/api/photo?id=${esc(id)}" target="_blank" rel="noopener"><img src="/api/photo?id=${esc(id)}" alt="掲示板の写真" loading="lazy"></a>`).join("")}</div>` : ""}
        ${x.here && room ? `<button class="go" data-act="dropNote" data-id="${x.id}">この記録を消す</button>` : ""}
      </li>`).join("")}</ul>` : `<p class="hint">まだありません。</p>`}
    </section>`;
  showNotePhotos();
}

/** 「貼った」などを押す前に選んだ状況を、その掲示場の記録として送る。 */
function sendQuick(n) {
  const conds = quick.n === n ? [...quick.conds] : [];
  quick = { n: null, conds: new Set() };
  const room = state.room;
  if (!room || !conds.length) return;
  sendNote(room.id, n, sharedTeamOf(n), { conditions: conds, difficulty: null, note: "" }, [])
    .then(() => loadHistory(true))
    .catch(() => toast("状況の記録を送れませんでした。あとで一覧の「記録」から入れてください。"));
}

async function saveNote(form) {
  const room = state.room;
  const n = form.dataset.n;
  const input = {
    conditions: [...form.querySelectorAll("input[name=cond]:checked")].map((el) => el.value),
    difficulty: Number(form.querySelector("input[name=difficulty]:checked")?.value) || null,
    note: form.noteText.value,
  };
  if (!input.conditions.length && !input.difficulty && !input.note.trim() && !notePhotos.length) return toast("写真・掲示板の状況・難しさ・メモのどれかを入れてください。");
  setBusy("記録を保存しています…");
  try {
    await sendNote(room.id, n, sharedTeamOf(n), input, notePhotos.map(({ mime, data }) => ({ mime, data })));
    notePhotos = [];
    // 記録したら、その掲示場は「貼った」にする（「見つからない」と報告したものは、そのまま）
    const finished = !state.done[n] && state.marks[n]?.status !== "missing";
    if (finished) setDone(n, true);
    toast(finished ? "記録を保存し、貼ったにしました。" : "記録を保存しました。");
    loadHistory(true);
    go("team"); // 地図の画面に戻る
  } catch (err) {
    toast(`保存できませんでした。電波のよいところでもう一度押してください（${err.message}）`);
  } finally {
    setBusy(null);
  }
}

async function startShare() {
  if (!state.plan) return;
  // 名前に日付は入れない（準備した日と貼る日は、同じとは限らない）
  const p = currentProject();
  const suggested = p && !["はじめのプロジェクト", "新しいプロジェクト"].includes(p.name) ? p.name : "小諸市 ポスター貼り";
  const name = prompt("共有の名前（班員の画面にも出ます）", suggested);
  if (name == null) return false;
  setBusy("URLを発行しています（ルートをデータベースに保存）…");
  try {
    const { id, adminKey } = await createRoom(name, snapshotOf());
    state.room = { id, adminKey, name: name.trim() || "ポスター貼り", updatedAt: Date.now(), members: {}, leaders: {}, by: {} };
    // この端末でつけていた貼った記録も送る
    for (const n of Object.keys(state.done)) pending[n] = { kind: "done", on: true };
    for (const [n, m] of Object.entries(state.marks)) if (!state.done[n]) pending[n] = { kind: "mark", status: m.status, note: m.note };
    persist();
    await flushPending();
    toast("URLを発行しました。班ごとのURLを送ってください。");
    return true;
  } catch (err) {
    toast(`URLを発行できませんでした（${err.message}）`);
    return false;
  } finally {
    setBusy(null);
    render();
  }
}

/** リンク（#r=…）で開いたとき、共有のルートと記録を読み込む。 */
async function joinFromHash() {
  const link = parseShareHash(location.hash);
  if (!link) return false;
  // 別の共有ルートは、別のプロジェクトで開く（今のルートや記録を上書きしない）。
  // 同じルートでも、班のURL（鍵なし）は班員として、管理用のURLは管理する人として、別々に開く
  // （管理する人の端末で班のURLを開いても、班員と同じ画面になるように）
  const asAdmin = !!link.adminKey;
  const sameRole = state.room?.id === link.id && !!state.room.adminKey === asAdmin;
  if (!sameRole && (state.plan || state.room)) {
    const found = projectOfRoom(link.id, asAdmin);
    if (found) switchProject(found.id);
    else createProject("共有のルート");
    location.reload(); // アドレスの #r=… は残したまま開き直す
    return true;
  }
  if (state.room?.id === link.id && (!link.adminKey || state.room.adminKey === link.adminKey)) {
    await pollRoom(true);
    if (link.team != null && link.team < state.plan.routes.length) { state.team = link.team; if (!link.adminKey) state.room.team = link.team; persist(); go("team"); }
    else if (link.adminKey) go("admin");
    else { state.room.team = null; persist(); go("plan"); } // 全班のURL
    return true;
  }
  const fresh = currentProject();
  setBusy("共有のルートを読み込んでいます…");
  try {
    const data = await fetchRoom(link.id, link.adminKey);
    if (link.adminKey && !data.admin) toast("管理用の鍵が合わないので、班員として開きました。");
    state.list = data.snapshot.list;
    state.plan = data.snapshot.plan;
    state.history = Array.isArray(data.snapshot.history) ? data.snapshot.history : [];
    state.room = { id: link.id, adminKey: data.admin ? link.adminKey : null, name: data.name, updatedAt: data.updatedAt, members: data.members || {}, leaders: data.leaders || {}, by: data.by || {} };
    state.done = data.done;
    state.marks = data.marks || {};
    state.room.starts = data.starts || {};
    state.room.took = data.took || {};
    state.room.notice = data.notice || null;
    const team = link.team != null && link.team < state.plan.routes.length ? link.team : null;
    state.team = team ?? 0;
    state.room.team = team; // 班員として開いた班（開き直したときに、この班の画面から始める）
    persist();
    view = team != null ? "team" : data.admin ? "admin" : "plan";
    if (fresh && (fresh.name === "共有のルート" || !fresh.total)) renameProject(fresh.id, data.admin ? data.name : `${data.name}（班員として）`);
    toast(`「${data.name}」を開きました。`);
  } catch (err) {
    toast(`共有を開けませんでした（${err.message}）`);
  } finally {
    setBusy(null);
    render();
  }
  return true;
}

/** 共有の最新の状態を取り直す（ルートが差し替えられていれば、ルートも）。 */
async function pollRoom(force = false) {
  const room = state.room;
  if (!room || (!force && document.hidden)) return;
  try {
    await flushPending();
    const lite = await fetchRoom(room.id, room.adminKey, true);
    let changed = false;
    if (lite.updatedAt > (room.updatedAt || 0)) {
      const full = await fetchRoom(room.id, room.adminKey);
      state.list = full.snapshot.list;
      state.plan = full.snapshot.plan;
      state.history = Array.isArray(full.snapshot.history) ? full.snapshot.history : [];
      loadHistory(true);
      room.updatedAt = full.updatedAt;
      if (state.team >= state.plan.routes.length) state.team = 0;
      changed = true;
      toast("共有のルートが新しくなりました。");
    }
    room.name = lite.name;
    if (lite.leaders && JSON.stringify(lite.leaders) !== JSON.stringify(room.leaders || {})) { room.leaders = lite.leaders; changed = true; }
    if (lite.members && JSON.stringify(lite.members) !== JSON.stringify(room.members)) { room.members = lite.members; changed = true; }
    if (applyServerDone(lite.done, lite.by, lite.marks)) changed = true;
    if (applyTiming(lite)) changed = true;
    if (applyNotice(lite.notice)) changed = true;
    room.checkedAt = Date.now();
    persist();
    // 入力中（担当者名など）は描き直さない
    const typing = document.activeElement?.matches?.("input[type=text], input:not([type]), textarea") || reporting;
    if ((changed || view === "admin") && !typing && !["note", "print", "bulk", "move"].includes(view)) render();
  } catch {
    /* 圏外などは、次の確認で取り直す */
  }
}
setInterval(() => pollRoom(), POLL_MS);
document.addEventListener("visibilitychange", () => { if (!document.hidden) pollRoom(); });

function leaveShare() {
  if (!confirm("この端末で共有をやめます（ルートと貼った記録は、この端末に残ります。ほかの人の共有はそのままです）。よろしいですか？")) return;
  state.room = null;
  persist();
  render();
}

/** 送る文（LINE・コピー用）。 */
function linkMessage(kind, i = 0) {
  const room = state.room, plan = state.plan, k = plan.routes.length;
  if (kind === "admin") return `【管理用】${room.name}\n全班の進捗・担当者名・見つからない報告を見られます。班員には送らないでください。\n${shareUrl(location.href, room.id, room.adminKey)}`;
  if (kind === "all") return `【${room.name}】全班のルート\n自分の班を選んで回り、貼ったら「貼った」を押してください。\n${shareUrl(location.href, room.id)}`;
  const who = memberList(room.members?.[i]).length ? `\n${membersText(i)}` : "";
  return `【${room.name}】${teamTitle(i, k)}${who}\n${plan.routes[i].numbers.length}か所のルートです。開くと、この班の順番がすぐ出ます。「まとめて案内」で回り、貼ったら「貼った」、見つからないときは「見つからない」を押してください。\n${teamUrl(location.href, room.id, i)}`;
}

async function copyText(text, what = "URL") {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what}をコピーしました。LINEなどに貼り付けて送れます。`);
  } catch {
    prompt("長押しでコピーしてください", text);
  }
}

/** まだURLを発行していなければ、発行する（ルートをデータベースに保存する）。 */
async function ensureRoom() {
  return !!state.room || (await startShare());
}

/** LINE で送るボタンとコピーのボタン。 */
const sendButtons = (kind, i = 0, lineLabel = "LINEで送る") => `
  <a class="btn line" href="${esc(lineShareUrl(linkMessage(kind, i)))}" target="_blank" rel="noopener">${lineLabel}</a>
  <button class="btn outline" data-act="copyLink" data-kind="${kind}" data-i="${i}">コピー</button>`;

/** 班ごとのURLの一覧（LINE で送る・コピー）。 */
function renderLinks(v) {
  setHeader("班ごとのURL", "plan");
  const room = state.room, plan = state.plan;
  if (!plan) { go("setup"); return; }
  if (!room) {
    v.innerHTML = `<section class="card"><h2>班ごとのURL</h2>
      <p class="hint">URLを発行すると、ルートがデータベースに保存され、班ごとのURLをLINEで送れるようになります。</p>
      <button class="btn wide" data-act="issueLinks">URLを発行する</button></section>`;
    return;
  }
  const k = plan.routes.length;
  v.innerHTML = `
    <section class="card">
      <h2>${esc(room.name)}</h2>
      <p class="hint">それぞれの班のLINEに、その班のURLを送ってください。開くと、その班のルートがすぐ出ます。ルートと貼った記録・報告はデータベースに保存され、どのスマホで開いても同じです。</p>
    </section>
    <ul class="links">
      ${plan.routes.map((r, i) => `<li class="card" style="--c:${teamColor(i)}">
        <div class="at-head"><span class="dot"></span><b>${esc(teamTitle(i, k))}</b><small class="muted">${r.numbers.length}か所</small></div>
        ${membersText(i) ? `<p class="crew">${esc(membersText(i))}</p>` : ""}
        <input class="url" readonly value="${esc(teamUrl(location.href, room.id, i))}" aria-label="${esc(teamTitle(i, k))}のURL">
        <div class="row">${sendButtons("team", i)}</div>
        <details class="qr"><summary>QRコードを出す</summary>${qrOf(teamUrl(location.href, room.id, i))}<p class="hint">相手のスマホのカメラで読んでもらうと、この班の画面が開きます。</p></details>
      </li>`).join("")}
    </ul>
    <section class="card">
      <h2>全班共通のURL</h2>
      <p class="hint">開くと全班の一覧が出て、自分の班を選べます。</p>
      <input class="url" readonly value="${esc(shareUrl(location.href, room.id))}" aria-label="全班共通のURL">
      <div class="row">${sendButtons("all")}</div>
    </section>
    ${room.adminKey ? `<section class="card">
      <h2>管理用のURL</h2>
      <p class="hint">進捗・担当者名・報告を見られるURLです。班員には送らないでください。なくすと管理画面を開けなくなるので、自分あてに保存しておいてください。</p>
      <div class="row"><button class="btn outline" data-act="copyLink" data-kind="admin">管理用のURLをコピー</button></div>
    </section>` : ""}
    <div class="row">
      <button class="btn outline" data-act="print">全班を印刷・PDF</button>
      <button class="btn outline" data-act="shareAll">全班の順番の一覧を送る</button>
    </div>`;
}

async function pushSnapshot() {
  const room = state.room;
  try {
    await replaceSnapshot(room.id, room.adminKey, snapshotOf());
    const data = await fetchRoom(room.id, room.adminKey, true);
    room.updatedAt = data.updatedAt;
    persist();
    toast("共有のルートを新しくしました。班員の画面も15秒ほどで切り替わります。");
    return true;
  } catch (err) {
    toast(`共有のルートを新しくできませんでした（${err.message}）`);
    return false;
  }
}

async function saveMemberNames() {
  const room = state.room;
  const members = {};
  document.querySelectorAll("input[name=member]").forEach((el) => { (members[el.dataset.i] ??= [])[+el.dataset.j] = el.value; });
  try {
    const res = await saveMembers(room.id, room.adminKey, members);
    room.members = res.members;
    room.leaders = res.leaders || leadersOf(res.members);
    persist();
    toast("担当者名を保存しました。");
  } catch (err) {
    toast(`保存できませんでした（${err.message}）`);
  }
  render();
}

const fmtTime = (ms) => new Date(ms).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });

/** ルート画面の下の、共有の案内。 */
function shareCard() {
  const room = state.room;
  if (!room) {
    return `<section class="card share">
      <h2>班ごとにURLを送る</h2>
      <p class="hint">URLを発行すると、ルートがデータベースに保存されます。班ごとのURLをLINEで送ると、班員は自分の班のルートをすぐ開き、貼った・見つからない・保留を記録できます。全班の進み具合と担当者は、管理画面で見られます。</p>
      <button class="btn wide" data-act="issueLinks">班ごとのURLを発行する</button>
    </section>`;
  }
  return `<section class="card share">
    <h2>共有中: ${esc(room.name)}${room.adminKey ? ` <button class="go" data-act="renameRoom">名前を変える</button>` : ""}</h2>
    <p class="hint">貼った記録は、みんなの画面に15秒ほどで反映されます。${room.checkedAt ? `最終確認 ${fmtTime(room.checkedAt)}` : ""}</p>
    <div class="row">
      <button class="btn" data-act="links">班ごとのURL（LINE・コピー）</button>
      ${room.adminKey ? `<button class="btn outline" data-act="admin">管理画面</button>` : ""}
    </div>
    ${room.adminKey ? `<div class="row">
      <button class="btn outline small" data-act="copyLink" data-kind="admin">管理用のURLをコピー</button>
      <button class="btn outline small" data-act="pushSnapshot">このルートで共有を更新</button>
    </div>` : ""}
    <button class="btn outline small wide" data-act="leaveShare">この端末で共有をやめる</button>
  </section>`;
}

/** 班の担当者の入力欄（1人目が運転手、2人目からが貼る係。最低2人分、入れた人数より1つ多く、最大 LIMITS.membersPerTeam）。 */
function memberInputs(i, k) {
  const names = memberList(state.room?.members?.[i]);
  const slots = Math.min(MEMBERS_MAX, Math.max(2, names.length + 1));
  return Array.from({ length: slots }, (_, j) => memberSlot(i, k, j, names[j])).join("");
}

function memberSlot(i, k, j, name = "") {
  const role = roleLabel(j);
  return `<label class="member"><span>${role}</span>
    <input name="member" data-i="${i}" data-j="${j}" maxlength="40" placeholder="${j === 0 ? "運転手の名前（班の名前になります）" : "貼る人の名前"}" value="${esc(name)}" aria-label="${teamName(i, k)}の${role}"></label>`;
}

/** 管理画面の、見つからない・保留の報告の一覧（新しい順）。 */
function reportsCard(boards, k) {
  const items = Object.entries(state.marks)
    .filter(([n]) => !state.done[n])
    .sort((a, b) => (a[1].status === b[1].status ? (b[1].at || 0) - (a[1].at || 0) : a[1].status === "missing" ? -1 : 1));
  if (!items.length) return `<section class="card"><h2>見つからない・保留の報告</h2><p class="hint">まだありません。</p></section>`;
  return `<section class="card">
    <h2>見つからない・保留の報告（${items.length}件）</h2>
    <ul class="reports">
      ${items.map(([n, m]) => {
        const t = m.team ?? sharedTeamOf(n);
        return `<li style="--c:${teamColor(t >= 0 ? t : 0)}">
          <span class="mark ${m.status}">${MARKS[m.status]}</span>
          <b>${esc(n)} ${esc(boards.get(n)?.name || "")}</b>
          <small>${t >= 0 ? esc(teamTitle(t, k)) : ""}${m.at ? `・${fmtTime(m.at)}` : ""}</small>
          ${m.note ? `<p class="small">${esc(m.note)}</p>` : ""}
          <span class="golinks">
            ${boards.get(n) ? `<a class="go" href="${esc(navUrl([boards.get(n)]))}" target="_blank" rel="noopener">地図</a>` : ""}
            <button class="go" data-act="unmark" data-n="${esc(n)}">報告を消す</button>
          </span>
        </li>`;
      }).join("")}
    </ul>
  </section>`;
}

function renderAdmin(v) {
  setHeader("管理画面", "plan");
  const room = state.room, plan = state.plan;
  if (!room?.adminKey || !plan) { v.innerHTML = `<p class="card">管理用のリンクで開いてください。</p>`; return; }
  const prog = teamProgress(plan, state.done, state.marks);
  const total = prog.reduce((s, p) => s + p.total, 0), done = prog.reduce((s, p) => s + p.done, 0);
  const boards = byNumber();
  const k = plan.routes.length;
  const pct = (d, t) => (t ? Math.round((d / t) * 100) : 0);
  v.innerHTML = `
    <section class="card">
      <h2>${esc(room.name)}</h2>
      ${room.notice ? `<p class="small">お知らせを出しています（下の「全班へのお知らせ」）</p>` : ""}
      <p class="big-progress"><b>${done}</b> / ${total}か所 貼りました（${pct(done, total)}%）</p>
      <div class="bar"><span style="width:${pct(done, total)}%"></span></div>
      <p class="hint">15秒ごとに自動で新しくなります。${room.checkedAt ? `最終確認 ${fmtTime(room.checkedAt)}` : ""}</p>
    </section>
    <section class="card">
      <h2>班ごとの進み具合と担当者</h2>
      <ul class="admin-teams">
        ${plan.routes.map((r, i) => {
          const p = prog[i];
          const rest = r.numbers.filter((n) => !state.done[n]);
          return `<li style="--c:${teamColor(i)}">
            <div class="at-head"><span class="dot"></span><b>${esc(teamTitle(i, k))}</b><small class="muted">担当 ${r.numbers.length}か所・目安 ${formatDuration(estimateMinutes(r.distance, r.fromHere ? rest.length : r.numbers.length, routeMode(plan, r), plan.workMin, factorOf(plan), routeSnow(plan, r)))}${r.load && r.load !== "normal" ? `・${LOADS[r.load]?.label}` : ""}</small></div>
            <div class="member-inputs">${memberInputs(i, k)}</div>
            <div class="bar"><span style="width:${pct(p.done, p.total)}%"></span></div>
            ${room.starts?.[i] ? `<p class="small">出発 ${fmtTime(room.starts[i])}${p.last ? `・最後 ${fmtTime(p.last)}（${fmtMinutes((p.last - room.starts[i]) / 1000)}）` : ""}</p>` : ""}
            <p class="small">${p.done} / ${p.total}か所（${pct(p.done, p.total)}%）${p.last ? `・最後に貼ったのは ${fmtTime(p.last)}` : "・まだ貼っていません"}${p.missing ? `・<span class="mark missing">見つからない ${p.missing}</span>` : ""}${p.hold ? `・<span class="mark hold">保留 ${p.hold}</span>` : ""}</p>
            <div class="row">
              <button class="btn outline small" data-act="bulk" data-i="${i}">紙の結果を入れる</button>
              ${rest.length ? `<button class="btn outline small" data-act="finishTeam" data-i="${i}">${esc(teamName(i, k))}終了</button>` : ""}
              ${rest.length && k > 1 ? `<button class="btn outline small" data-act="move" data-i="${i}">残りをほかの班へ</button>` : ""}
            </div>
            ${rest.length ? `<details><summary>残り${rest.length}か所</summary><ul class="rest">${rest.map((n) => `<li>${esc(n)} ${esc(boards.get(n)?.name || "")}</li>`).join("")}</ul></details>` : `<p class="small good">すべて貼り終えました</p>`}
          </li>`;
        }).join("")}
      </ul>
      <button class="btn wide" data-act="saveMembers">担当者名を保存</button>
      <p class="hint">1人目は運転手、2人目からは貼る係です。運転手の名前は「1班（山田班）」のように班の名前に入り、班員の画面にも出ます。貼る係の名前は、管理用のリンクを持っている人だけが見られます。名前を入れると、次の人の欄が増えます（1班${MEMBERS_MAX}人まで）。</p>
    </section>
    ${reportsCard(boards, k)}
    ${noticeCard()}
    <div class="row">
      <button class="btn" data-act="links">班ごとのURL（LINE・コピー）</button>
      <button class="btn outline" data-act="print">全班を印刷・PDF</button>
    </div>`;
}

// ---------- 全班へのお知らせ ----------
/** 班員の画面の上に出すお知らせ（閉じたものは、新しいお知らせが来るまで出さない）。 */
function noticeBanner() {
  const n = state.room?.notice;
  if (!n?.text || state.room.noticeHidden === n.at) return "";
  return `<section class="card notice" role="status">
    <p class="label">全班へのお知らせ（${fmtTime(n.at)}）</p>
    <p class="ntext">${esc(n.text)}</p>
    <button class="go" data-act="hideNotice">閉じる</button>
  </section>`;
}

/** サーバーのお知らせを取り込む（変わったら true。新しいお知らせは知らせる）。 */
function applyNotice(n) {
  const room = state.room;
  const next = n?.text ? n : null;
  if (JSON.stringify(next) === JSON.stringify(room.notice || null)) return false;
  const fresh = next && next.at > (room.notice?.at || 0);
  room.notice = next;
  if (fresh) {
    toast(`お知らせ: ${next.text}`);
    navigator.vibrate?.(300);
  }
  return true;
}

function noticeCard() {
  const n = state.room.notice;
  return `<section class="card">
    <h2>全班へのお知らせ</h2>
    ${n ? `<p class="small">今出しているお知らせ（${fmtTime(n.at)}）</p><p class="ntext notice-now">${esc(n.text)}</p>` : `<p class="hint">今はお知らせを出していません。</p>`}
    <textarea name="noticeText" maxlength="${NOTICE_MAX}" rows="3" placeholder="例: 雪が強くなってきたので、14時で切り上げて戻ってください">${esc(noticeDraft)}</textarea>
    <div class="row">
      <button class="btn" data-act="sendNotice">全班に送る</button>
      ${n ? `<button class="btn outline" data-act="clearNotice">お知らせを消す</button>` : ""}
    </div>
    <p class="hint">班のURLを開いているスマホの画面の上に、15秒ほどで出ます。新しいお知らせを送ると、前のお知らせと入れ替わります。紙で回っている班には、電話で伝えてください。</p>
  </section>`;
}

async function saveNotice(text) {
  const room = state.room;
  if (text.trim() === "" && !room.notice) return toast("お知らせの文を入れてください。");
  try {
    const res = await sendNotice(room.id, room.adminKey, text);
    room.notice = res.notice;
    noticeDraft = "";
    persist();
    toast(res.notice ? "全班にお知らせを送りました。" : "お知らせを消しました。");
  } catch (err) {
    toast(`送れませんでした（${err.message}）`);
  }
  render();
}

// ---------- 紙の結果をまとめて入れる・班の終了 ----------
const pad2 = (x) => String(x).padStart(2, "0");
/** 時刻（ms）を「10:35」に。 */
const clockOf = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
/** 時刻（ms）の日付を「2026-12-15」に。 */
const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

/** 管理用: 班の結果をまとめて保存する（items: [{ number, status, note, at }]）。 */
async function saveResults(i, items, start = null) {
  const room = state.room;
  setBusy("保存しています…");
  try {
    const res = await sendResults(room.id, room.adminKey, i, items, start);
    applyServerDone(res.done, res.by, res.marks);
    applyTiming(res);
    persist();
    return true;
  } catch (err) {
    toast(`保存できませんでした（${err.message}）`);
    return false;
  } finally {
    setBusy(null);
  }
}

/** 班の残りを、まとめて「貼った」にする（「見つからない」はそのまま）。 */
async function finishTeam(i) {
  const plan = state.plan, k = plan.routes.length;
  const r = plan.routes[i];
  const rest = r.numbers.filter((n) => !state.done[n] && state.marks[n]?.status !== "missing");
  const missing = r.numbers.filter((n) => !state.done[n] && state.marks[n]?.status === "missing").length;
  if (!rest.length) return toast("残りはありません。");
  if (!confirm(`${teamTitle(i, k)}を終了にして、残り${rest.length}か所をすべて「貼った」にします。${missing ? `「見つからない」の${missing}か所はそのままです。` : ""}\n貼れなかったところがあれば、あとで「紙の結果を入れる」で直せます。よろしいですか？`)) return;
  if (await saveResults(i, rest.map((number) => ({ number, status: "done" })))) toast(`${teamName(i, k)}を終了にしました（${rest.length}か所を貼ったにしました）。`);
  render();
}

function renderBulk(v) {
  setHeader("紙の結果を入れる", "admin");
  const room = state.room, plan = state.plan;
  if (!room?.adminKey || !plan) { v.innerHTML = `<p class="card">管理用のリンクで開いてください。</p>`; return; }
  const k = plan.routes.length;
  const i = Math.min(bulkTeam, k - 1);
  const r = plan.routes[i];
  const boards = byNumber();
  const list = r.numbers.map((n) => boards.get(n)).filter(Boolean);
  const started = room.starts?.[i];
  const rest = r.numbers.filter((n) => !state.done[n] && state.marks[n]?.status !== "missing");
  const STATUS = [["", "未"], ["done", "貼った"], ["missing", "見つからない"], ["hold", "保留"]];
  v.innerHTML = `
    <section class="card">
      <h2>紙の結果をまとめて入れる</h2>
      <label class="field">班
        <select name="bulkTeam">${plan.routes.map((_, j) => `<option value="${j}" ${j === i ? "selected" : ""}>${esc(teamTitle(j, k))}</option>`).join("")}</select>
      </label>
      <p class="hint">印刷した紙を見ながら、変わったところだけ直して「保存する」を押してください。貼った時刻は空でもかまいません（書いてあれば、次の選挙のかかった時間の参考になります）。難しさとメモは、掲示場の記録に残ります。</p>
    </section>
    <form class="card bulk" data-form="bulk" data-i="${i}" data-start="${started ? clockOf(started) : ""}" style="--c:${teamColor(i)}">
      <div class="bulk-head">
        <label>日付 <input type="date" name="day" value="${dayOf(started || Date.now())}"></label>
        <label>出発の時刻 <input type="time" name="start" value="${started ? clockOf(started) : ""}"></label>
      </div>
      <div class="row"><button type="button" class="btn outline small" data-act="bulkAllDone">「未」の行をすべて「貼った」にする</button></div>
      <ol class="bulk-rows">
        ${list.map((b, idx) => {
          const n = b.number, d = state.done[n], m = !d && state.marks[n];
          const st = d ? "done" : m ? m.status : "";
          return `<li data-n="${esc(n)}" data-was="${st}" data-at="${d ? clockOf(d) : ""}" data-note="${esc(m?.note || "")}">
            <p class="bname"><span class="num" style="--c:${teamColor(i)}">${idx + 1}</span><b>${esc(n)}　${esc(b.name)}</b></p>
            <div class="seg bseg" role="radiogroup" aria-label="${esc(n)}の結果">
              ${STATUS.map(([val, t]) => `<label><input type="radio" name="st-${idx}" value="${val}" ${st === val ? "checked" : ""}><span>${t}</span></label>`).join("")}
            </div>
            <div class="bulk-more">
              <label>貼った時刻 <input type="time" name="at-${idx}" value="${d ? clockOf(d) : ""}"></label>
              <label>難しさ <select name="diff-${idx}"><option value="">―</option>${DIFFICULTY.map((t, j) => `<option value="${j + 1}">${j + 1} ${esc(t)}</option>`).join("")}</select></label>
              <input name="memo-${idx}" maxlength="150" placeholder="メモ・見つからない理由" value="${esc(m?.note || "")}" aria-label="${esc(n)}のメモ">
            </div>
          </li>`;
        }).join("")}
      </ol>
      <button class="btn big" type="submit">保存する</button>
      ${rest.length ? `<button type="button" class="btn outline wide" data-act="finishTeam" data-i="${i}">${esc(teamName(i, k))}終了（残り${rest.length}か所をすべて貼ったにする）</button>` : ""}
    </form>`;
}

async function saveBulk(f) {
  const i = +f.dataset.i;
  const room = state.room;
  const day = f.day.value;
  const items = [], notes = [];
  f.querySelectorAll(".bulk-rows > li").forEach((li, idx) => {
    const n = li.dataset.n;
    const st = f.querySelector(`input[name="st-${idx}"]:checked`)?.value ?? "";
    const at = f[`at-${idx}`].value;
    const memo = f[`memo-${idx}`].value.trim();
    const diff = +f[`diff-${idx}`].value || null;
    const mark = st && st !== "done";
    if (st !== li.dataset.was || (st === "done" && at !== li.dataset.at) || (mark && memo !== li.dataset.note)) {
      items.push({ number: n, status: st || null, note: mark ? memo : null, at: st === "done" ? clockToMs(day, at) : null });
    }
    // 難しさと、貼ったところのメモは、掲示場の記録（次の選挙の参考）に残す
    if (diff || (st === "done" && memo)) notes.push({ number: n, input: { conditions: [], difficulty: diff, note: st === "done" ? memo : "" } });
  });
  const start = f.start.value && f.start.value !== f.dataset.start ? clockToMs(day, f.start.value) : null;
  if (!items.length && !notes.length && !start) return toast("変わったところがありません。");
  if ((items.length || start) && !(await saveResults(i, items, start))) return;
  let failed = 0;
  for (const x of notes) {
    try { await sendNote(room.id, x.number, i, x.input, []); } catch { failed++; }
  }
  toast(`${items.length}か所の結果${notes.length ? `と${notes.length - failed}件の記録` : ""}を保存しました。${failed ? `記録${failed}件は保存できませんでした。` : ""}`);
  if (notes.length) await loadHistory(true);
  render();
  window.scrollTo(0, 0);
}

// ---------- 残りの掲示場をほかの班に付け替える ----------
function renderMove(v) {
  setHeader("残りをほかの班へ", "admin");
  const room = state.room, plan = state.plan;
  if (!room?.adminKey || !plan) { v.innerHTML = `<p class="card">管理用のリンクで開いてください。</p>`; return; }
  const k = plan.routes.length;
  if (k < 2) { v.innerHTML = `<p class="card">班が1つなので、付け替えられません。</p>`; return; }
  const from = Math.min(moveFrom, k - 1);
  const to = moveTo != null && moveTo !== from && moveTo < k ? moveTo : (from + 1) % k;
  const boards = byNumber();
  const rest = plan.routes[from].numbers.filter((n) => !state.done[n]);
  const opts = (sel, skip) => plan.routes.map((_, j) => (j === skip ? "" : `<option value="${j}" ${j === sel ? "selected" : ""}>${esc(teamTitle(j, k))}（残り${remaining(plan.routes[j].numbers, state.done).length}か所）</option>`)).join("");
  v.innerHTML = `
    <section class="card">
      <h2>残りの掲示場を、ほかの班に付け替える</h2>
      <p class="hint">体調や雪で回れなくなった班の残りを、ほかの班に回します。付け替えたあと、両方の班の順番を、最後に貼った掲示場から計算し直します。班員の画面も15秒ほどで切り替わります。</p>
      <label class="field">付け替える班<select name="moveFrom">${opts(from, -1)}</select></label>
      <label class="field">受け取る班<select name="moveTo">${opts(to, from)}</select></label>
    </section>
    <form class="card" data-form="move" data-to="${to}">
      ${rest.length ? `
        <p class="label">付け替える掲示場（${esc(teamTitle(from, k))}の残り${rest.length}か所）</p>
        <div class="row">
          <button type="button" class="btn outline small" data-act="moveAll" data-on="1">すべて選ぶ</button>
          <button type="button" class="btn outline small" data-act="moveAll" data-on="0">すべて外す</button>
        </div>
        <ul class="move-list">
          ${rest.map((n) => {
            const m = state.marks[n];
            return `<li><label class="check"><input type="checkbox" name="mv" value="${esc(n)}" checked> ${esc(n)} ${esc(boards.get(n)?.name || "")}${m ? `<span class="mark ${m.status}">${MARKS[m.status]}</span>` : ""}</label></li>`;
          }).join("")}
        </ul>
        <button class="btn big" type="submit">${esc(teamTitle(to, k))}に付け替える</button>`
      : `<p>${esc(teamTitle(from, k))}の残りはありません。</p>`}
    </form>`;
}

/** 班の順番を、最後に貼った掲示場（なければ出発地点）から計算し直す。貼ったものは前に残す。 */
async function reorderRoute(i, numbers) {
  const plan = state.plan, r = plan.routes[i], boards = byNumber();
  const doneOnes = numbers.filter((n) => state.done[n]);
  const rest = numbers.filter((n) => !state.done[n]).map((n) => boards.get(n)).filter(Boolean);
  const last = doneOnes.length ? boards.get(doneOnes.reduce((a, b) => (state.done[b] > state.done[a] ? b : a))) : null;
  const start = last ? { lat: last.lat, lon: last.lon } : routeStart(plan, r);
  const end = routeEnd(plan, r);
  r.fromHere = doneOnes.length > 0;
  if (!rest.length) {
    r.numbers = doneOnes;
    r.distance = 0;
    r.path = null;
    return;
  }
  const result = await solveWithFallback({ start, stops: rest, mode: routeMode(plan, r), snow: routeSnow(plan, r), roads: plan.roads, options: { end, timeLimitMs: 2500 } });
  const route = result.routes[0];
  const order = route.order.map((j) => rest[j]);
  r.numbers = [...doneOnes, ...order.map((b) => b.number)];
  r.distance = route.distance * (plan.roads && !route.path ? ROAD_FACTOR : 1);
  r.path = route.path || [start, ...order, ...(end ? [end] : [])].map((p) => [p.lat, p.lon]);
}

async function doMove(from, to, moving) {
  const plan = state.plan, k = plan.routes.length;
  if (!moving.length) return toast("付け替える掲示場を選んでください。");
  if (from === to || !plan.routes[to]) return toast("受け取る班を選んでください。");
  if (!confirm(`${moving.length}か所を、${teamTitle(from, k)}から${teamTitle(to, k)}に付け替えて、両方の班の順番を計算し直します。よろしいですか？`)) return;
  const before = JSON.stringify(plan.routes);
  const moved = moveBoards(plan.routes[from].numbers, plan.routes[to].numbers, moving);
  setBusy(BUSY_TEXT);
  try {
    await reorderRoute(from, moved.from);
    await reorderRoute(to, moved.to);
    if (!(await pushSnapshot())) throw new Error("共有のルートを新しくできませんでした");
    persist();
    toast(`${moved.moved}か所を${teamName(to, k)}に付け替えました。${teamName(to, k)}にも知らせてください。`);
    view = "admin";
  } catch (err) {
    plan.routes = JSON.parse(before);
    persist();
    toast(`付け替えられませんでした: ${err.message}`);
  } finally {
    setBusy(null);
    render();
    window.scrollTo(0, 0);
  }
}

/** QR コードの絵（作れないときは空）。 */
function qrOf(url) {
  try { return `<span class="qrcode">${qrSvg(url, { label: "この班のURLのQRコード" })}</span>`; } catch { return ""; }
}


const actions = {
  csv: () => $("#csvfile").click(),
  startShare,
  issueLinks: async () => { if (await ensureRoom()) go("links"); },
  issueTeam: async () => { if (await ensureRoom()) render(); },
  links: () => go("links"),
  startTeam: (el) => startTeam(+el.dataset.i),
  print: (el) => { printTeam = el.dataset.i == null ? null : +el.dataset.i; go("print"); },
  doPrint: () => window.print(),
  note: async (el) => {
    noteNumber = el.dataset.n;
    notePhotos = [];
    go("note");
    await loadHistory(true);
    // 入力を始めていなければ、読み直した記録で描き直す
    const f = document.querySelector("form[data-form=note]");
    const dirty = f && (notePhotos.length || f.querySelector("input[name=cond]:checked") || f.querySelector("input[name=difficulty]:checked") || f.noteText.value);
    if (view === "note" && !dirty) render();
  },
  dropPhoto: (el) => { notePhotos.splice(+el.dataset.k, 1); showNotePhotos(); },
  dropNote: async (el) => {
    if (!confirm("この記録を消します。よろしいですか？")) return;
    try { await deleteNote(state.room.id, +el.dataset.id); await loadHistory(true); render(); toast("記録を消しました。"); }
    catch (err) { toast(`消せませんでした（${err.message}）`); }
  },
  copyLink: (el) => copyText(linkMessage(el.dataset.kind, +el.dataset.i || 0), el.dataset.kind === "admin" ? "管理用のURL" : "URL"),
  hold: (el) => { sendQuick(el.dataset.n); setMark(el.dataset.n, "hold"); reporting = null; toast("保留にしました。最後にもう一度案内します。"); render(); window.scrollTo(0, 0); },
  report: (el) => { reporting = el.dataset.n; render(); },
  cancelReport: () => { reporting = null; render(); },
  unmark: (el) => { setMark(el.dataset.n, null); render(); },
  pushSnapshot,
  leaveShare,
  saveMembers: saveMemberNames,
  admin: () => go("admin"),
  bulk: (el) => { bulkTeam = +el.dataset.i || 0; go("bulk"); },
  bulkAllDone: () => {
    document.querySelectorAll(".bulk-rows > li").forEach((li, idx) => {
      if (li.querySelector(`input[name="st-${idx}"]:checked`)?.value === "") li.querySelector(`input[name="st-${idx}"][value="done"]`).checked = true;
    });
  },
  finishTeam: (el) => finishTeam(+el.dataset.i),
  move: (el) => { moveFrom = +el.dataset.i || 0; moveTo = null; go("move"); },
  moveAll: (el) => document.querySelectorAll("input[name=mv]").forEach((c) => { c.checked = el.dataset.on === "1"; }),
  sendNotice: () => saveNotice(document.querySelector("textarea[name=noticeText]")?.value || ""),
  clearNotice: () => { if (confirm("お知らせを消します。よろしいですか？")) saveNotice(""); },
  hideNotice: () => { state.room.noticeHidden = state.room.notice?.at; persist(); render(); },
  pick: (el) => {
    pickTarget = el.dataset.target;
    const p = getPlace(pickTarget);
    pickPoint = p ? { lat: p.lat, lon: p.lon } : null;
    go("pick");
  },
  pickOk: () => { setPlace(pickTarget, { ...pickPoint, label: "地図で選んだ地点" }); go("setup"); },
  here: async (el) => {
    try {
      setPlace(el.dataset.target, { ...(await currentPosition()), label: "現在地" });
      render();
    } catch (err) { toast(err.message); }
  },
  editTeam: (el) => { editingTeam = { i: +el.dataset.i, which: el.dataset.which }; render(); },
  closeTeam: () => { editingTeam = null; render(); },
  resetTeam: (el) => { state.teamPlaces[+el.dataset.i] = {}; editingTeam = null; persist(); render(); },
  choose: (el) => {
    const r = results[el.dataset.target]?.[+el.dataset.i];
    if (!r) return;
    setPlace(el.dataset.target, { lat: r.lat, lon: r.lon, label: r.name });
    render();
  },
  solve: solveAll,
  setup: () => go("setup"),
  toNext: () => { mapFocus = "next"; window.scrollTo({ top: 0, behavior: "smooth" }); updateMap(); },
  team: (el) => { state.team = +el.dataset.i; persist(); go("team"); },
  done: (el) => { sendQuick(el.dataset.n); setDone(el.dataset.n, true); reporting = null; render(); window.scrollTo(0, 0); },
  replan: replanTeam,
  share: () => shareText(teamText(state.team)),
  shareAll: () => shareText(state.plan.routes.map((_, i) => teamText(i)).join("\n\n")),
  doImport,
  clearDone: () => {
    if (!confirm("貼った記録をすべて消します。よろしいですか？")) return;
    state.done = {};
    state.marks = {};
    persist();
    render();
  },
  clearAll: () => {
    if (!confirm("このプロジェクトの一覧・出発地点・ルート・貼った記録を消して、最初の設定に戻します。元に戻せません。よろしいですか？（ほかのプロジェクトは消えません）")) return;
    clear();
    reopen();
  },
  renameRoom: async () => {
    const room = state.room;
    const name = prompt("共有の名前（班員の画面やLINEの文に出ます）", room.name);
    if (name == null || !name.trim()) return;
    try {
      room.name = (await renameRoom(room.id, room.adminKey, name)).name;
      persist();
      toast("名前を変えました。");
    } catch (err) {
      toast(err.message);
    }
    render();
  },
  projects: () => { projectsBack = view === "projects" ? projectsBack : view; go("projects"); },
  openProject: (el) => {
    if (el.dataset.id === currentProject()?.id) { go(projectsBack || (state.plan ? "plan" : "setup")); return; }
    switchProject(el.dataset.id);
    reopen();
  },
  renameProject: (el) => {
    const p = loadIndex().items.find((x) => x.id === el.dataset.id);
    const name = prompt("プロジェクトの名前", p?.name || "");
    if (name == null) return;
    renameProject(el.dataset.id, name);
    render();
  },
  deleteProject: (el) => {
    const p = loadIndex().items.find((x) => x.id === el.dataset.id);
    if (!p || !confirm(`「${p.name}」を消します。一覧・ルート・貼った記録が、この端末から消えます。元に戻せません。よろしいですか？${p.roomId ? "\n（班のURLで共有している記録は、サーバーには残ります）" : ""}`)) return;
    const wasCurrent = p.id === currentProject()?.id;
    deleteProject(p.id);
    if (wasCurrent) reopen();
    else render();
  },
};

$("#view").addEventListener("click", (e) => {
  const nav = e.target.closest("a[data-start]");
  if (nav) startTeam(+nav.dataset.start, true);
  const el = e.target.closest("[data-act]");
  if (!el || el.disabled) return;
  e.preventDefault();
  actions[el.dataset.act]?.(el);
});

$("#view").addEventListener("change", async (e) => {
  const el = e.target;
  if (el.name === "quick") {
    const n = document.querySelector(".card.next [data-act=done]")?.dataset.n;
    if (quick.n !== n) quick = { n, conds: new Set() };
    if (el.checked) quick.conds.add(el.value); else quick.conds.delete(el.value);
    return;
  }
  if (el.name === "historyRoom") {
    state.history = el.checked ? [...new Set([...state.history, el.value])] : state.history.filter((r) => r !== el.value);
    persist();
    loadHistory(true);
    if (state.room?.adminKey) pushSnapshot(); // 班員の画面も同じ記録を出す
    return;
  }
  if (el.name === "hideDone") {
    hideDone = el.value === "1";
    localStorage.setItem("pn-hide-done", hideDone ? "1" : "0");
    render();
    return;
  }
  if (el.name === "photo") {
    const files = [...(el.files || [])];
    el.value = "";
    const room = PHOTO_LIMITS.perNote - notePhotos.length;
    if (files.length > room) toast(`写真は${PHOTO_LIMITS.perNote}枚までです。`);
    for (const f of files.slice(0, Math.max(0, room))) {
      try { notePhotos.push(await shrinkPhoto(f)); } catch { toast("写真を読めませんでした。"); }
    }
    showNotePhotos();
    return;
  }
  if (["cond", "difficulty", "noteText"].includes(el.name)) return;
  if (el.name === "bulkTeam") { bulkTeam = +el.value; render(); return; }
  if (el.name === "moveFrom") { moveFrom = +el.value; if (moveTo === moveFrom) moveTo = null; render(); return; }
  if (el.name === "moveTo") { moveTo = +el.value; render(); return; }
  if (el.closest("form[data-form=bulk]")) return;
  if (el.name === "printTeam") { printTeam = el.value === "" ? null : +el.value; render(); return; }
  if (el.matches(".stops input[type=checkbox]")) {
    setDone(el.dataset.n, el.checked);
    render();
    return;
  }
  if (el.matches("select[data-field]")) {
    importDraft.mapping[el.dataset.field] = el.value === "" ? undefined : +el.value;
    render();
    return;
  }
  const s = state.settings;
  if (el.name === "mode") s.mode = el.value;
  else if (el.name === "snow" && SNOW_LEVELS[el.value]) { s.snow = el.value; persist(); render(); return; }
  else if (el.name === "workMin") s.workMin = Math.max(0, Math.min(60, Math.round(+el.value) || 0));
  else if (el.name === "teams") s.teams = Math.max(1, Math.min(MAX_TEAMS, Math.round(+el.value) || 1));
  else if (el.name === "teamSnow") {
    const i = +el.dataset.i;
    state.teamPlaces[i] = { ...state.teamPlaces[i], snow: SNOW_LEVELS[el.value] ? el.value : undefined };
    persist();
    render();
    return;
  }
  else if (el.name === "teamLoad") {
    const i = +el.dataset.i;
    state.teamPlaces[i] = { ...state.teamPlaces[i], load: LOADS[el.value] && el.value !== "normal" ? el.value : undefined };
    persist();
    render();
    return;
  }
  else if (el.name === "teamMode") {
    const i = +el.dataset.i;
    state.teamPlaces[i] = { ...state.teamPlaces[i], mode: el.value || undefined };
    persist();
    render();
    return;
  }
  else if (["returnToStart", "skipDone", "roads"].includes(el.name)) s[el.name] = el.checked;
  else if (el.name === "endFixed") s.endFixed = el.value === "1";
  else return;
  persist();
  if (["returnToStart", "endFixed", "teams"].includes(el.name)) render(); // 終点や班ごとの入力を出し入れする
});

$("#view").addEventListener("submit", (e) => {
  const { form, target } = e.target.dataset;
  if (form === "newProject") {
    e.preventDefault();
    createProject(e.target.name.value);
    reopen();
    return;
  }
  if (form === "search") {
    e.preventDefault();
    searchAll(target, e.target.q.value);
    return;
  }
  if (form === "note") {
    e.preventDefault();
    saveNote(e.target);
    return;
  }
  if (form === "bulk") {
    e.preventDefault();
    saveBulk(e.target);
    return;
  }
  if (form === "move") {
    e.preventDefault();
    doMove(moveFrom, +e.target.dataset.to, [...e.target.querySelectorAll("input[name=mv]:checked")].map((c) => c.value));
    return;
  }
  if (form === "missing") {
    e.preventDefault();
    const f = e.target;
    const reason = f.reason.value || "";
    const extra = f.note.value.trim();
    sendQuick(f.dataset.n);
    setMark(f.dataset.n, "missing", extra ? `${reason}（${extra}）` : reason);
    reporting = null;
    toast("見つからないと報告しました。次の掲示場へ進みます。");
    render();
    window.scrollTo(0, 0);
    return;
  }
  if (form !== "latlon") return;
  e.preventDefault();
  const p = C.parseLatLon(e.target.ll.value);
  if (!p) return toast("「緯度,経度」の形で入れてください（例: 36.3265,138.4255）。");
  setPlace(target, { ...p, label: "入力した地点" });
  render();
});

$("#view").addEventListener("input", (e) => {
  if (e.target.name === "noticeText") { noticeDraft = e.target.value; return; }
  if (e.target.name === "member") {
    // 最後の欄に名前を入れたら、次の人の欄を足す
    const box = e.target.closest(".member-inputs");
    const inputs = box.querySelectorAll("input[name=member]");
    if (e.target === inputs[inputs.length - 1] && e.target.value.trim() && inputs.length < MEMBERS_MAX) {
      box.insertAdjacentHTML("beforeend", memberSlot(+e.target.dataset.i, state.plan.routes.length, inputs.length));
    }
    return;
  }
  const form = e.target.closest("form[data-form=search]");
  if (form && e.target.name === "q") searchLocal(form.dataset.target, e.target.value);
});

$("#hproj").addEventListener("click", () => {
  if (!isMember()) { actions.projects(); return; }
  const p = adminProject(state.room?.id);
  if (!p) return;
  switchProject(p.id);
  location.hash = "admin"; // 開き直したら管理画面を出す
  location.reload();
});
$("#hstatus").addEventListener("click", () => go("status"));

$("#csvfile").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (file) readCsv(file);
});

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch(() => { /* オフライン対応なしでも動く */ });
}

fetch("data/komoro-places.json")
  .then((res) => (res.ok ? res.json() : null))
  .then((data) => { if (data?.places) places = data.places; })
  .catch(() => { /* 一覧がなくても、住所・地図・現在地で決められる */ });

fetch("data/komoro-boundary.json")
  .then((res) => (res.ok ? res.json() : null))
  .then((data) => { if (data?.rings) { boundary = data.rings; render(); } })
  .catch(() => { /* 境界がなくても動く（市の外の警告と境界線が出ないだけ） */ });

// 一覧がまだなければ、小諸市の掲示場を入れておく（スマホを変えても、ほかの人が開いても同じ一覧から始められる）
// 前に「見本」を入れていた端末も、小諸市の掲示場に切り替える
if ((!state.list || state.list.name?.startsWith("見本")) && !state.room && !parseShareHash(location.hash)) {
  if (state.list) { state.plan = null; state.done = {}; state.marks = {}; view = "setup"; }
  applyKomoroList({ ask: false });
}

if (location.hash === "#projects") { history.replaceState(null, "", location.pathname); view = "projects"; }
if (location.hash === "#admin") { history.replaceState(null, "", location.pathname); if (state.room?.adminKey && state.plan) view = "admin"; }
render();
joinFromHash().then((joined) => { joining = false; syncUrl(); if (!joined) pollRoom(); });
window.addEventListener("hashchange", () => {
  if (location.hash === "#projects") { history.replaceState(null, "", location.pathname); go("projects"); return; }
  joining = true;
  joinFromHash().finally(() => { joining = false; syncUrl(); });
});
