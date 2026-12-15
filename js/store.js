// 端末内の保存（localStorage）。共有していないときは、サーバーには何も送らない（共有は js/room.js）。
// 選挙ごとに「プロジェクト」を分けて保存する。目次（INDEX）に一覧と今のプロジェクトを持ち、中身はプロジェクトごとのキーに置く。
const OLD_KEY = "posternavi:v1"; // プロジェクトを分ける前の保存先（あれば最初のプロジェクトに移す）
const INDEX_KEY = "posternavi:projects";
const dataKey = (id) => `posternavi:p:${id}`;
export const PROJECT_NAME_MAX = 40;

const storage = () => globalThis.localStorage;

function readJson(key) {
  try {
    const raw = storage().getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  try {
    storage().setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function remove(key) {
  try { storage().removeItem(key); } catch { /* 消せなくても続ける */ }
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/** プロジェクト名を整える（前後の空白を除き、長すぎるものは切る）。空なら fallback。 */
export function cleanProjectName(name, fallback = "新しいプロジェクト") {
  const s = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, PROJECT_NAME_MAX);
  return s || fallback;
}

/** 一覧に出す要約（保存した中身から作る）。 */
export function projectSummary(data) {
  const boards = data?.list?.boards || [];
  const done = data?.done || {};
  return {
    listName: data?.list?.name || "",
    total: boards.length,
    doneCount: boards.filter((b) => done[b.number]).length,
    teams: data?.plan?.routes?.length || 0,
    roomId: data?.room?.id || null,
    roomName: data?.room?.name || "",
  };
}

const blank = (id, name, now = Date.now()) => ({ id, name, createdAt: now, updatedAt: now, ...projectSummary(null) });

function writeIndex(index) {
  return writeJson(INDEX_KEY, index);
}

/** 目次を読む。まだなければ作る（前の保存があれば、それを最初のプロジェクトにする）。 */
export function loadIndex() {
  let index = readJson(INDEX_KEY);
  if (!index || !Array.isArray(index.items) || !index.items.length) {
    const old = readJson(OLD_KEY);
    const id = newId();
    index = { current: id, items: [{ ...blank(id, cleanProjectName(old?.room?.name, "はじめのプロジェクト")), ...projectSummary(old) }] };
    if (old && writeJson(dataKey(id), old)) remove(OLD_KEY);
    writeIndex(index);
  }
  if (!index.items.some((p) => p.id === index.current)) index.current = index.items[0].id;
  return index;
}

export function currentProject() {
  const index = loadIndex();
  return index.items.find((p) => p.id === index.current);
}

export function load() {
  return readJson(dataKey(loadIndex().current));
}

/** 保存できなければ false（容量がいっぱい・プライベートブラウズなど）。 */
export function save(state) {
  const index = loadIndex();
  if (!writeJson(dataKey(index.current), state)) return false;
  index.items = index.items.map((p) => (p.id === index.current ? { ...p, updatedAt: Date.now(), ...projectSummary(state) } : p));
  return writeIndex(index);
}

/** 今のプロジェクトの中身を消す（プロジェクト自体は残る）。 */
export function clear() {
  const index = loadIndex();
  remove(dataKey(index.current));
  index.items = index.items.map((p) => (p.id === index.current ? { ...p, updatedAt: Date.now(), ...projectSummary(null) } : p));
  writeIndex(index);
}

/** 新しいプロジェクトを作って、今のプロジェクトにする。作った id を返す。 */
export function createProject(name) {
  const index = loadIndex();
  const id = newId();
  index.items.unshift(blank(id, cleanProjectName(name)));
  index.current = id;
  writeIndex(index);
  return id;
}

export function switchProject(id) {
  const index = loadIndex();
  if (!index.items.some((p) => p.id === id)) return false;
  index.current = id;
  return writeIndex(index);
}

export function renameProject(id, name) {
  const index = loadIndex();
  index.items = index.items.map((p) => (p.id === id ? { ...p, name: cleanProjectName(name, p.name) } : p));
  writeIndex(index);
}

/** プロジェクトを消す。最後の1つを消したときは、空のプロジェクトを1つ作る。 */
export function deleteProject(id) {
  const index = loadIndex();
  remove(dataKey(id));
  index.items = index.items.filter((p) => p.id !== id);
  if (!index.items.length) index.items = [blank(newId(), "新しいプロジェクト")];
  if (index.current === id) index.current = index.items[0].id;
  writeIndex(index);
}

/** 管理用の鍵を持つプロジェクト（この端末で、管理する人として開いたもの）。roomId があれば、その共有のものを先に返す。 */
export function adminProject(roomId = null) {
  const admins = loadIndex().items
    .map((p) => ({ p, room: readJson(dataKey(p.id))?.room }))
    .filter((x) => x.room?.id && x.room.adminKey);
  return (admins.find((x) => x.room.id === roomId) || admins[0])?.p || null;
}

/**
 * 共有のルーム id から、それを開いているプロジェクトを探す。
 * admin が true なら管理用の鍵を持つもの、false なら班員として開いたものだけ（同じ端末で両方を別々に持てる）。
 */
export function projectOfRoom(roomId, admin = null) {
  return loadIndex().items.find((p) => {
    if (p.roomId !== roomId) return false;
    if (admin == null) return true;
    return !!readJson(dataKey(p.id))?.room?.adminKey === admin;
  }) || null;
}
