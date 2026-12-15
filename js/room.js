// 進捗の共有のサーバー（/api/room）とのやりとり。
const API = "/api/room";

async function call(method, body, adminKey, query = "") {
  const res = await fetch(`${API}${query}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(adminKey ? { "x-admin-key": adminKey } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  let data = null;
  try { data = await res.json(); } catch { /* 本文なし */ }
  if (!res.ok) throw new Error(data?.error || `通信できませんでした（${res.status}）`);
  return data;
}

export const createRoom = (name, snapshot) => call("POST", { action: "create", name, snapshot });
export const fetchRoom = (id, adminKey, lite = false) => call("GET", null, adminKey, `?id=${encodeURIComponent(id)}${lite ? "&lite=1" : ""}`);
export const sendDone = (id, number, on, team) => call("POST", { action: "done", id, number, on, team });
export const sendMark = (id, number, status, note, team) => call("POST", { action: "mark", id, number, status, note, team });
export const saveMembers = (id, adminKey, members) => call("POST", { action: "members", id, adminKey, members });
export const replaceSnapshot = (id, adminKey, snapshot) => call("POST", { action: "snapshot", id, adminKey, snapshot });
export const sendStart = (id, team) => call("POST", { action: "start", id, team });
export const sendNote = (id, number, team, input, photos) => call("POST", { action: "note", id, number, team, ...input, photos });
export const deleteNote = (id, noteId) => call("POST", { action: "deleteNote", id, noteId });
export const fetchHistory = (places, room, include = []) => call("POST", { action: "history", places, room, include });
export const renameRoom = (id, adminKey, name) => call("POST", { action: "rename", id, adminKey, name });
export const sendNotice = (id, adminKey, text) => call("POST", { action: "notice", id, adminKey, text });
export const sendResults = (id, adminKey, team, items, start = null) => call("POST", { action: "results", id, adminKey, team, items, start });
