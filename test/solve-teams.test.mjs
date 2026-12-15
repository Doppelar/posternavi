// node --test で実行する。班ごとに雪道の慣れを変えて、小諸市の掲示場を分けて回る順を解く。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { autoMapping, buildBoards, readTable } from "../js/core.js";

// solve.js は道路データを fetch で読むので、ファイルから返す
globalThis.fetch = async (url) => {
  const body = readFileSync(new URL(url));
  return { ok: true, json: async () => JSON.parse(body.toString("utf8")) };
};
const { solve } = await import("../js/solve.js");

const table = readTable(readFileSync(new URL("../data/komoro-boards.csv", import.meta.url)));
const { boards } = buildBoards(table, autoMapping(table.headers, table.rows));
const station = { lat: 36.32653, lon: 138.42554 };

test("班ごとの雪道の慣れでルートを解き、班ごとに慣れを返す", async () => {
  const levels = ["beginner", "normal", "expert", "beginner"];
  const result = await solve({
    start: station, stops: boards.slice(0, 40), mode: "driving", snow: "normal", roads: true,
    options: { workMin: 3, timeLimitMs: 300, teamDepots: levels.map((snow, i) => ({ start: station, end: station, mode: "driving", ...(i === 1 ? {} : { snow }) })) },
  });
  assert.deepEqual(result.routes.map((r) => r.snow), ["beginner", "normal", "expert", "beginner"], "決めていない班は共通の慣れ");
  assert.equal(result.routes.reduce((s, r) => s + r.order.length, 0), 40, "全部の掲示場をどこかの班が回る");
  for (const r of result.routes) {
    assert.ok(r.path.length >= 2);
    if (r.order.length) assert.ok(r.distance > 0);
  }
});

test("担当量が「少なめ」の班は、「多め」の班より掲示場が少ない", async () => {
  const loads = ["light", "normal", "heavy"];
  const result = await solve({
    start: station, stops: boards.slice(0, 60), mode: "driving", snow: "expert", roads: true,
    options: { workMin: 3, timeLimitMs: 600, teamDepots: loads.map((load) => ({ start: station, end: station, mode: "driving", load })) },
  });
  const counts = result.routes.map((r) => r.order.length);
  assert.deepEqual(result.routes.map((r) => r.load), loads);
  assert.equal(counts.reduce((a, b) => a + b, 0), 60);
  assert.ok(counts[0] < counts[2], `少なめ ${counts[0]}・多め ${counts[2]}`);
});
