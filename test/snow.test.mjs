// node --test で実行する。雪道・凍結への慣れで、道の選び方と時間の見積もりが変わることを確かめる。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { estimateMinutes, snowFactor, SNOW_LEVELS } from "../js/plan.js";
import { CAR_BACK, CAR_FWD, FOOT, BIKE, distanceMatrix, loadNetwork, routePath } from "../js/roads.js";
import { distance } from "../js/tsp.js";
import { BRIDGE, roadGrade, wayClass } from "../tools/build-komoro.mjs";
import { decodePng, pixelHeight } from "../tools/dem.mjs";

const ALL = CAR_FWD | CAR_BACK | FOOT | BIKE;

test("慣れている人は、どの道も同じ走りにくさ（雪のないときと同じ）", () => {
  for (let c = 0; c < 6; c++) assert.equal(snowFactor("expert", c | BRIDGE, 30), 1);
});

test("不慣れなほど、狭い道・急な坂・橋を走りにくいとみなす", () => {
  assert.equal(snowFactor("beginner", 0, 0), 1, "幹線道路の平らなところはそのまま");
  assert.ok(snowFactor("beginner", 3, 0) > snowFactor("normal", 3, 0));
  assert.ok(snowFactor("normal", 3, 0) > snowFactor("expert", 3, 0));
  assert.ok(snowFactor("beginner", 0, 12) > snowFactor("beginner", 0, 3), "急な坂ほど避ける");
  assert.ok(snowFactor("beginner", 0 | BRIDGE, 0) > 1, "橋は凍りやすい");
  assert.equal(snowFactor("beginner", 0, 40), 4, "坂の分は +3 まで");
});

test("雪道に不慣れなほど、時間はゆっくりめに見積もる", () => {
  const t = (s) => estimateMinutes(10000, 0, "driving", 0, 1, s);
  assert.equal(t("expert"), 30);
  assert.ok(t("beginner") > t("normal") && t("normal") > t("expert"));
  assert.ok(Object.values(SNOW_LEVELS).every((s) => s.label && s.speed > 0));
});

// 左下 0 から右上 2 へ。近道は細い急坂（0→3→2）、遠回りは幹線道路（0→1→2）。
const P = [[36.0, 138.0], [36.0, 138.012], [36.008, 138.012], [36.006, 138.004]];
function net() {
  const q = (v) => Math.round(v * 1e5);
  const nodes = [];
  let pl = 0, po = 0;
  for (const [lat, lon] of P) { nodes.push(q(lat) - pl, q(lon) - po); pl = q(lat); po = q(lon); }
  const edges = { a: [], b: [], len: [], f: [], c: [], s: [], g: [] };
  for (const [a, b, c, s] of [[0, 1, 0, 0], [1, 2, 0, 0], [0, 3, 3, 14], [3, 2, 3, 14]]) {
    edges.a.push(a); edges.b.push(b); edges.f.push(ALL); edges.c.push(c); edges.s.push(s); edges.g.push(0);
    edges.len.push(Math.round(distance({ lat: P[a][0], lon: P[a][1] }, { lat: P[b][0], lon: P[b][1] }) * 10));
  }
  return loadNetwork({ v: 2, nodes, edges });
}
const pts = [{ lat: 36.0, lon: 138.0 }, { lat: 36.008, lon: 138.012 }];

test("慣れている人は近道の細い坂を、不慣れな人は遠回りでも幹線道路を通る", () => {
  const n = net();
  const used = distanceMatrix(n, pts, "driving", 1.3, "expert");
  const unused = distanceMatrix(n, pts, "driving", 1.3, "beginner");
  assert.ok(unused.lengths[1] > used.lengths[1] + 100, `${unused.lengths[1]} vs ${used.lengths[1]}`);
  assert.ok(Math.abs(used.matrix[1] - used.lengths[1]) < 1e-6, "慣れている人は重み＝本当の長さ");
  assert.ok(unused.matrix[1] >= unused.lengths[1]);
  // 地図に描く線も、幹線道路の角（点1）を通る
  const line = routePath(n, pts, unused.snaps, "driving", "beginner");
  assert.ok(line.some(([la, lo]) => la === 36.0 && lo === 138.012), JSON.stringify(line));
  const line2 = routePath(n, pts, used.snaps, "driving", "expert");
  assert.ok(line2.some(([la, lo]) => la === 36.006 && lo === 138.004));
});

test("道の種類がない古い道路データは、生活道路・平らとして読む", () => {
  const data = JSON.parse(readFileSync(new URL("../data/komoro.json", import.meta.url), "utf8"));
  assert.equal(data.edges.c.length, data.edges.a.length);
  assert.equal(data.edges.s.length, data.edges.a.length);
  delete data.edges.c; delete data.edges.s;
  const n = loadNetwork(data);
  assert.equal(n.edges[0].cls, 2);
  assert.equal(n.edges[0].grade, 0);
});

test("OpenStreetMap のタグから道の種類を決める", () => {
  assert.equal(wayClass({ highway: "primary" }), 0);
  assert.equal(wayClass({ highway: "tertiary" }), 1);
  assert.equal(wayClass({ highway: "residential" }), 2);
  assert.equal(wayClass({ highway: "residential", surface: "gravel" }), 3);
  assert.equal(wayClass({ highway: "track" }), 3);
  assert.equal(wayClass({ highway: "footway" }), 4);
  assert.equal(wayClass({ highway: "steps" }), 5);
  assert.equal(wayClass({ highway: "secondary", bridge: "yes" }), 0 | BRIDGE);
});

test("坂の急さは、標高の差 ÷ 道のりの平均（橋・トンネルは 0）", () => {
  // 北へ約200m、標高は 1m 進むごとに 0.1m 上がる（10%）
  const pts = [[36.0, 138.0], [36.0018, 138.0]];
  const elevation = (lat) => (lat - 36.0) * 111000 * 0.1;
  const g = roadGrade(pts, elevation);
  assert.ok(g >= 9 && g <= 11, `${g}`);
  assert.equal(roadGrade(pts, elevation, { bridge: "yes" }), 0);
  assert.equal(roadGrade(pts, null), 0);
  assert.equal(roadGrade([[36.0, 138.0], [36.00005, 138.0]], elevation), 0, "短すぎる道は 0");
});

test("標高タイルの PNG を読み、画素を標高にする", () => {
  // 2×1 の RGB 画像（フィルタなし）を作る
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.from([0, 0, 0x27, 0x10, 0x80, 0, 0]); // 100.00m と、データなし
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  const { width, height, rgb } = decodePng(png);
  assert.deepEqual([width, height], [2, 1]);
  assert.equal(pixelHeight(rgb[0], rgb[1], rgb[2]), 100);
  assert.ok(Number.isNaN(pixelHeight(rgb[3], rgb[4], rgb[5])));
  assert.equal(pixelHeight(0xff, 0xff, 0xff), -0.01, "海面より低いところ");
});
