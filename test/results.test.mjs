// 紙の結果のまとめ入力・お知らせ・付け替え・QR コードの部品のテスト。
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanNotice, cleanResults, clockToMs, moveBoards, NOTICE_MAX, paperIntervals } from "../js/share.js";
import { qrMatrix, qrSvg } from "../js/qr.js";

test("cleanResults: 知らない番号・種類を除き、同じ番号は最後の行を使う", () => {
  const rows = cleanResults([
    { number: "1-1", status: "done", at: 1000, note: "x" },
    { number: "1-2", status: "missing", note: " 撤去 " },
    { number: "9-9", status: "done" },
    { number: "1-3", status: "bad" },
    { number: "1-3", status: "" },
    { number: "1-1", status: "hold", at: 5 },
  ], new Set(["1-1", "1-2", "1-3"]));
  assert.deepEqual(rows, [
    { number: "1-1", status: "hold", note: null, at: null },
    { number: "1-2", status: "missing", note: "撤去", at: null },
    { number: "1-3", status: null, note: null, at: null },
  ]);
});

test("paperIntervals: 書いた時刻の順に、前の記録（または出発）からの時間にする", () => {
  const m = 60_000;
  const rows = [
    { number: "b", status: "done", at: 25 * m },
    { number: "a", status: "done", at: 10 * m },
    { number: "c", status: "done", at: null },
    { number: "d", status: "missing", at: null },
  ];
  assert.deepEqual(paperIntervals(rows, [1 * m]), { a: 540, b: 900 });
  assert.deepEqual(paperIntervals(rows, []), { a: null, b: 900 });
  // ほかの記録が間にあれば、そこから数える
  assert.deepEqual(paperIntervals(rows, [1 * m, 20 * m]), { a: 540, b: 300 });
});

test("clockToMs: 日付と「10:35」から時刻を作る", () => {
  assert.equal(clockToMs("2026-12-15", "10:35"), new Date(2026, 11, 15, 10, 35).getTime());
  assert.equal(clockToMs("2026-12-15", "9:05"), new Date(2026, 11, 15, 9, 5).getTime());
  assert.equal(clockToMs("2026-12-15", ""), null);
  assert.equal(clockToMs("2026-12-15", "25:00"), null);
  assert.equal(clockToMs("", "10:00"), null);
});

test("moveBoards: 選んだものだけ、元の順のまま後ろに足す", () => {
  assert.deepEqual(moveBoards(["a", "b", "c", "d"], ["x"], ["d", "b", "zz", "x"]), { from: ["a", "c"], to: ["x", "b", "d"], moved: 2 });
});

test("cleanNotice: 制御文字を除き、長さをそろえる", () => {
  assert.equal(cleanNotice("  雪です\n戻って\u0007 "), "雪です\n戻って");
  assert.equal(cleanNotice("あ".repeat(NOTICE_MAX + 10)).length, NOTICE_MAX);
});

test("qrMatrix: 長さに合った大きさで、位置検出パターンがある", () => {
  const url = "https://posternavi.vercel.app/#r=AbCdEfGhIjKlMnOp&t=3";
  const m = qrMatrix(url);
  assert.equal(m.length, 33); // 56バイト → 型番4（33×33）
  for (const [r, c] of [[0, 0], [0, m.length - 7], [m.length - 7, 0]]) {
    assert.equal(m[r][c], true);
    assert.equal(m[r + 1][c + 1], false);
    assert.equal(m[r + 3][c + 3], true);
  }
  assert.equal(qrMatrix("a").length, 21);
  assert.throws(() => qrMatrix("x".repeat(300)));
  assert.match(qrSvg(url), /^<svg [^>]*viewBox="0 0 41 41"/);
});
