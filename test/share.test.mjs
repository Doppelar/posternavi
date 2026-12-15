// node --test で実行する。進捗の共有の決まり（サーバーと画面の両方が使う）を確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanMembers, ID_RE, KEY_RE, parseShareHash, shareUrl, snapshotProblem, teamProgress } from "../js/share.js";

const snap = () => ({
  list: { name: "一覧", boards: [{ number: "1-1", name: "A", lat: 36.3, lon: 138.4 }, { number: "1-2", name: "B", lat: 36.31, lon: 138.41 }] },
  plan: { routes: [{ numbers: ["1-1"] }, { numbers: ["1-2"] }] },
});

test("共有するルートの中身を確かめる", () => {
  assert.equal(snapshotProblem(snap()), null);
  assert.match(snapshotProblem(null), /ありません/);
  const s = snap(); s.plan.routes[0].numbers.push("9-9");
  assert.match(snapshotProblem(s), /一覧にない/);
  const t = snap(); t.list.boards[0].lat = "x";
  assert.match(snapshotProblem(t), /位置/);
});

test("担当者名は、班の数の中・40文字まで・空は消す", () => {
  assert.deepEqual(cleanMembers({ 0: " 山田 ", 1: "", 5: "範囲外", x: "no" }, 2), { 0: "山田" });
  assert.equal(cleanMembers({ 0: "あ".repeat(60) }, 1)[0].length, 40);
  assert.deepEqual(cleanMembers({ 0: "a\u0007b" }, 1), { 0: "ab" }, "制御文字は除く");
  assert.deepEqual(cleanMembers(null, 3), {});
});

test("班ごとの進み具合を数える", () => {
  const p = teamProgress(snap().plan, { "1-2": 1000 });
  assert.deepEqual(p, [{ done: 0, total: 1, last: null }, { done: 1, total: 1, last: 1000 }]);
});

test("共有のリンクを作り、読み戻す（管理用の鍵は # の後ろ）", () => {
  const id = "abcdEFGH1234_-xy", key = "k".repeat(32);
  assert.ok(ID_RE.test(id) && KEY_RE.test(key));
  const member = shareUrl("https://posternavi.vercel.app/?x=1#old", id);
  assert.equal(member, `https://posternavi.vercel.app/#r=${id}`);
  assert.deepEqual(parseShareHash(new URL(member).hash), { id, adminKey: null });
  const admin = shareUrl("https://posternavi.vercel.app/", id, key);
  assert.deepEqual(parseShareHash(new URL(admin).hash), { id, adminKey: key });
  assert.equal(parseShareHash("#r=short"), null);
  assert.deepEqual(parseShareHash(`#r=${id}&k=bad`), { id, adminKey: null });
});
