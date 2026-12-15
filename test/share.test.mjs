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

test("担当者名は班ごとに複数（1人目がリーダー）・40文字まで・空は消す", () => {
  assert.deepEqual(cleanMembers({ 0: [" 山田 ", "", "佐藤"], 1: "", 5: ["範囲外"], x: ["no"] }, 2), { 0: ["山田", "佐藤"] });
  assert.deepEqual(cleanMembers({ 0: "鈴木" }, 1), { 0: ["鈴木"] }, "前の形（名前1つ）も受け付ける");
  assert.equal(cleanMembers({ 0: ["あ".repeat(60)] }, 1)[0][0].length, 40);
  assert.equal(cleanMembers({ 0: Array.from({ length: 10 }, (_, i) => `人${i}`) }, 1)[0].length, 6);
  assert.deepEqual(cleanMembers({ 0: ["a\u0007b", null] }, 1), { 0: ["ab"] }, "制御文字は除く");
  assert.deepEqual(cleanMembers(null, 3), {});
});

test("班の担当は運転手と貼る係。班の名前は運転手の名前から", async () => {
  const { crewText, roleLabel } = await import("../js/share.js");
  assert.equal(roleLabel(0), "運転手");
  assert.equal(roleLabel(2), "貼る係2");
  assert.equal(crewText(["山田", "佐藤", "鈴木"]), "運転手 山田／貼る係 佐藤・鈴木");
  assert.equal(crewText(["山田"]), "運転手 山田");
  assert.equal(crewText([]), "");
});

test("班の名前は、運転手の名前から「1班（山田班）」にする", async () => {
  const { leadersOf, teamLabel, memberList } = await import("../js/share.js");
  assert.deepEqual(leadersOf({ 0: ["山田", "佐藤"], 2: "鈴木", 3: [] }), { 0: "山田", 2: "鈴木" });
  assert.equal(teamLabel("1班", "山田"), "1班（山田班）");
  assert.equal(teamLabel("2班", "青年部班"), "2班（青年部班）", "「班」は重ねない");
  assert.equal(teamLabel("3班", undefined), "3班");
  assert.deepEqual(memberList("鈴木"), ["鈴木"]);
  assert.deepEqual(memberList(undefined), []);
});

test("班ごとの進み具合を数える", () => {
  const p = teamProgress(snap().plan, { "1-2": 1000 });
  assert.deepEqual(p, [{ done: 0, total: 1, last: null, missing: 0, hold: 0 }, { done: 1, total: 1, last: 1000, missing: 0, hold: 0 }]);
});

test("共有のリンクを作り、読み戻す（管理用の鍵は # の後ろ）", () => {
  const id = "abcdEFGH1234_-xy", key = "k".repeat(32);
  assert.ok(ID_RE.test(id) && KEY_RE.test(key));
  const member = shareUrl("https://posternavi.vercel.app/?x=1#old", id);
  assert.equal(member, `https://posternavi.vercel.app/#r=${id}`);
  assert.deepEqual(parseShareHash(new URL(member).hash), { id, adminKey: null, team: null });
  const admin = shareUrl("https://posternavi.vercel.app/", id, key);
  assert.deepEqual(parseShareHash(new URL(admin).hash), { id, adminKey: key, team: null });
  assert.equal(parseShareHash("#r=short"), null);
  assert.deepEqual(parseShareHash(`#r=${id}&k=bad`), { id, adminKey: null, team: null });
});

test("次に向かう掲示場: 貼った・報告したものは飛ばし、最後に保留へ戻る", async () => {
  const { routeQueue } = await import("../js/share.js");
  const nums = ["a", "b", "c", "d"];
  let q = routeQueue(nums, { a: 1 }, { b: { status: "hold" }, c: { status: "missing" } });
  assert.deepEqual(q, { active: ["d"], held: ["b"], missing: ["c"], next: "d", revisit: false });
  q = routeQueue(nums, { a: 1, d: 2 }, { b: { status: "hold" }, c: { status: "missing" } });
  assert.equal(q.next, "b");
  assert.equal(q.revisit, true);
  q = routeQueue(nums, { a: 1, b: 1, d: 2 }, { c: { status: "missing" } });
  assert.equal(q.next, null, "見つからないだけが残れば、回り終わり");
});

test("途中からまとめて案内: その掲示場から、まだ回っていないものを最大10か所", async () => {
  const { batchFrom } = await import("../js/share.js");
  const nums = Array.from({ length: 15 }, (_, i) => `n${i}`);
  assert.deepEqual(batchFrom(nums, 2, { n3: 1 }, { n4: { status: "hold" } }, 4), ["n2", "n5", "n6", "n7"]);
  assert.deepEqual(batchFrom(nums, 4, {}, { n4: { status: "hold" } }, 2), ["n4", "n5"], "選んだ掲示場は保留でも入れる");
  assert.equal(batchFrom(nums, 0, {}, {}).length, 10);
});

test("班ごとのURLとLINEのリンク", async () => {
  const { teamUrl, lineShareUrl, parseShareHash } = await import("../js/share.js");
  const id = "abcdEFGH1234_-xy";
  const url = teamUrl("https://posternavi.vercel.app/?a=1#x", id, 2);
  assert.equal(url, `https://posternavi.vercel.app/#r=${id}&t=3`);
  assert.deepEqual(parseShareHash(new URL(url).hash), { id, adminKey: null, team: 2 });
  assert.equal(parseShareHash(`#r=${id}&t=0`).team, null);
  assert.equal(parseShareHash(`#r=${id}&t=x`).team, null);
  assert.equal(lineShareUrl("3班 a&b\nhttps://x/#r=1"), "https://line.me/R/share?text=3%E7%8F%AD%20a%26b%0Ahttps%3A%2F%2Fx%2F%23r%3D1");
});

test("班ごとの進み具合に、見つからない・保留の数も出す（貼ったものは数えない）", async () => {
  const { teamProgress, cleanNote } = await import("../js/share.js");
  const plan = { routes: [{ numbers: ["a", "b", "c"] }] };
  const [p] = teamProgress(plan, { a: 5 }, { a: { status: "missing" }, b: { status: "missing" }, c: { status: "hold" } });
  assert.deepEqual(p, { done: 1, total: 3, last: 5, missing: 1, hold: 1 });
  assert.equal(cleanNote(" 撤去\u0007済み\n電柱裏 "), "撤去済み\n電柱裏");
  assert.equal(cleanNote("あ".repeat(300)).length, 200);
});

test("記録: 場所の鍵・入力のそろえ方・かかった時間・前回からの見積もり", async () => {
  const { placeKey, cleanNoteInput, intervalSec, fmtMinutes, historyEstimate } = await import("../js/share.js");
  assert.equal(placeKey({ lat: 36.326549, lon: 138.42554 }), "36.3265,138.4255");
  assert.deepEqual(cleanNoteInput({ conditions: ["敷地内にある", "敷地内にある", "凍結", "嘘"], difficulty: "4", note: " 裏 " }), { conditions: ["敷地内にある"], difficulty: 4, note: "裏" });
  assert.equal(cleanNoteInput({ difficulty: "" }).difficulty, null);
  assert.equal(cleanNoteInput({ difficulty: 6 }).difficulty, null, "5段階の外");
  assert.equal(cleanNoteInput({ difficulty: 2.5 }).difficulty, null);
  const { fmtDifficulty } = await import("../js/share.js");
  assert.equal(fmtDifficulty(4), "難しい（4/5）");
  assert.equal(fmtDifficulty(null), "");
  assert.equal(intervalSec(1000, 61000), 60);
  assert.equal(intervalSec(null, 5000), null);
  assert.equal(intervalSec(0, 7 * 3600 * 1000), null, "出発がわからない");
  assert.equal(intervalSec(1, 7 * 3600 * 1000), null, "6時間より長いのは休憩・翌日として数えない");
  assert.equal(fmtMinutes(30), "1分");
  assert.equal(fmtMinutes(12), "1分未満");
  assert.equal(fmtMinutes(3600), "1時間");
  assert.equal(fmtMinutes(3900), "1時間5分");
  const boards = [{ lat: 36.1, lon: 138.1 }, { lat: 36.2, lon: 138.2 }, { lat: 36.3, lon: 138.3 }];
  const e = historyEstimate(boards, { "36.1000,138.1000": { avgSec: 600 }, "36.2000,138.2000": { avgSec: 300 }, "36.3000,138.3000": { avgSec: null } });
  assert.deepEqual(e, { sec: 900, known: 2, total: 3, perBoard: 450 });
});
