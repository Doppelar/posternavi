// node --test で実行する。同梱した小諸市の掲示場一覧が、そのまま取り込めることを確かめる。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { autoMapping, buildBoards, readTable } from "../js/core.js";
import { insidePolygon } from "../js/roads.js";

const table = readTable(readFileSync(new URL("../data/komoro-boards.csv", import.meta.url)));
const { boards, issues } = buildBoards(table, autoMapping(table.headers, table.rows));

test("小諸市の掲示場151か所を、取りこぼしなく読める", () => {
  assert.equal(boards.length, 151);
  assert.deepEqual(issues, []);
  assert.deepEqual(boards[0], { number: "1-1", name: "六道欅先", address: "小原", lat: 36.3125588, lon: 138.4301567 });
  assert.deepEqual(boards.at(-1), { number: "21-8", name: "糠地公民館前", address: "糠地", lat: 36.3625209, lon: 138.4007458 });
});

test("掲示場はすべて小諸市の中にある", () => {
  const { rings } = JSON.parse(readFileSync(new URL("../data/komoro-boundary.json", import.meta.url), "utf8"));
  assert.deepEqual(boards.filter((b) => !insidePolygon(b, rings)).map((b) => b.number), []);
});
