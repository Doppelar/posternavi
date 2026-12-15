import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// 端末の保存（localStorage）の代わり
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const S = await import("../js/store.js");

const sample = (name, done = {}) => ({
  list: { name, boards: [{ number: "1-1" }, { number: "1-2" }, { number: "2-1" }] },
  done,
  plan: { routes: [{ numbers: [] }, { numbers: [] }] },
  room: null,
});

beforeEach(() => mem.clear());

test("前の保存は、最初のプロジェクトに移す", () => {
  mem.set("posternavi:v1", JSON.stringify(sample("小諸市", { "1-1": 1 })));
  const index = S.loadIndex();
  assert.equal(index.items.length, 1);
  assert.equal(index.items[0].name, "はじめのプロジェクト");
  assert.equal(index.items[0].doneCount, 1);
  assert.equal(S.load().list.name, "小諸市");
  assert.equal(mem.has("posternavi:v1"), false);
});

test("何もなければ、空のプロジェクトを1つ作る", () => {
  assert.equal(S.loadIndex().items.length, 1);
  assert.equal(S.load(), null);
});

test("プロジェクトごとに別々に保存し、切り替えられる", () => {
  S.loadIndex();
  const first = S.currentProject().id;
  S.save(sample("A", { "1-1": 1, "2-1": 2 }));
  const second = S.createProject("  2027年 市議選  ");
  assert.equal(S.currentProject().name, "2027年 市議選");
  assert.equal(S.load(), null);
  S.save(sample("B"));
  S.switchProject(first);
  assert.equal(S.load().list.name, "A");
  const items = S.loadIndex().items;
  assert.deepEqual(items.map((p) => p.id), [second, first]);
  assert.equal(items.find((p) => p.id === first).doneCount, 2);
  assert.equal(items.find((p) => p.id === first).teams, 2);
});

test("名前を変える・消す（最後の1つを消しても、空のものが残る）", () => {
  S.loadIndex();
  const a = S.currentProject().id;
  S.renameProject(a, "");
  assert.equal(S.currentProject().name, "はじめのプロジェクト");
  S.renameProject(a, "x".repeat(60));
  assert.equal(S.currentProject().name.length, S.PROJECT_NAME_MAX);
  const b = S.createProject("B");
  S.save(sample("B"));
  S.deleteProject(b);
  assert.equal(S.currentProject().id, a);
  assert.equal(mem.has(`posternavi:p:${b}`), false);
  S.deleteProject(a);
  assert.equal(S.loadIndex().items.length, 1);
  assert.notEqual(S.currentProject().id, a);
});

test("共有のルームから、プロジェクトを探す", () => {
  S.loadIndex();
  S.save({ ...sample("A"), room: { id: "r1", name: "市議選" } });
  const id = S.currentProject().id;
  S.createProject("B");
  assert.equal(S.projectOfRoom("r1").id, id);
  assert.equal(S.projectOfRoom("r2"), null);
});

test("同じ共有でも、管理用と班員用は別のプロジェクトとして探す", () => {
  S.loadIndex();
  S.save({ ...sample("A"), room: { id: "r1", name: "市議選", adminKey: "k".repeat(32) } });
  const admin = S.currentProject().id;
  S.createProject("班員");
  S.save({ ...sample("A"), room: { id: "r1", name: "市議選", adminKey: null } });
  const member = S.currentProject().id;
  assert.equal(S.projectOfRoom("r1", true).id, admin);
  assert.equal(S.projectOfRoom("r1", false).id, member);
  S.deleteProject(member);
  assert.equal(S.projectOfRoom("r1", false), null);
});


test("共有のURLなしで開いたら、班員として開いたプロジェクトではなく、管理する人の側を開く", () => {
  S.loadIndex();
  S.save({ ...sample("A"), room: { id: "r1", name: "a", adminKey: "k".repeat(32) } });
  const own = S.currentProject().id;
  S.createProject("班員");
  S.save({ ...sample("A"), room: { id: "r1", name: "a", adminKey: null } });
  S.preferOwnProject();
  assert.equal(S.currentProject().id, own);
  S.preferOwnProject();
  assert.equal(S.currentProject().id, own);
});

test("管理する人の側がなければ、新しく作って開く", () => {
  S.loadIndex();
  S.save({ ...sample("A"), room: { id: "r1", name: "a", adminKey: null } });
  const member = S.currentProject().id;
  S.preferOwnProject();
  assert.notEqual(S.currentProject().id, member);
  assert.equal(S.load(), null);
});
