// 国土地理院の標高タイル（dem_png、ズーム14、約10mごと）から、緯度経度の標高を読む。
// 道の坂の急さを出すのに使う（tools/build-komoro.mjs から呼ぶ）。
//   タイル: https://cyberjapandata.gsi.go.jp/xyz/dem_png/14/{x}/{y}.png を {dir}/{x}_{y}.png に保存したもの
//   出典: 国土地理院 標高タイル（基盤地図情報 数値標高モデル）
import { existsSync, readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

export const DEM_ZOOM = 14;

/** 8ビット RGB の PNG（インターレースなし）を読み、{ width, height, rgb } にする。 */
export function decodePng(buf) {
  let pos = 8, width = 0, height = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString("latin1", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 2 || data[12] !== 0) throw new Error("8ビット RGB の PNG だけ読めます");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 3, stride = width * bpp;
  const rgb = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= bpp ? rgb[dst + i - bpp] : 0, b = y ? rgb[dst - stride + i] : 0, c = y && i >= bpp ? rgb[dst - stride + i - bpp] : 0;
      let v;
      if (ft === 0) v = x;
      else if (ft === 1) v = x + a;
      else if (ft === 2) v = x + b;
      else if (ft === 3) v = x + ((a + b) >> 1);
      else { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      rgb[dst + i] = v & 255;
    }
  }
  return { width, height, rgb };
}

/** 標高タイルの1画素を標高（m）にする。データなしは NaN。 */
export function pixelHeight(r, g, b) {
  const x = r * 65536 + g * 256 + b;
  if (x === 8388608) return NaN;
  return (x < 8388608 ? x : x - 16777216) * 0.01;
}

/** タイルを置いたフォルダから、(lat, lon) の標高を返す関数を作る（近くの4画素から補間）。 */
export function elevationReader(dir) {
  const tiles = new Map();
  const tile = (x, y) => {
    const key = `${x}_${y}`;
    if (!tiles.has(key)) {
      const file = `${dir}/${key}.png`;
      tiles.set(key, existsSync(file) ? decodePng(readFileSync(file)) : null);
    }
    return tiles.get(key);
  };
  const n = 2 ** DEM_ZOOM * 256;
  const pixel = (px, py) => {
    const t = tile(Math.floor(px / 256), Math.floor(py / 256));
    if (!t) return NaN;
    const i = ((py % 256) * 256 + (px % 256)) * 3;
    return pixelHeight(t.rgb[i], t.rgb[i + 1], t.rgb[i + 2]);
  };
  return (lat, lon) => {
    const fx = ((lon + 180) / 360) * n - 0.5;
    const r = (lat * Math.PI) / 180;
    const fy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), dx = fx - x0, dy = fy - y0;
    const h00 = pixel(x0, y0), h10 = pixel(x0 + 1, y0), h01 = pixel(x0, y0 + 1), h11 = pixel(x0 + 1, y0 + 1);
    return h00 * (1 - dx) * (1 - dy) + h10 * dx * (1 - dy) + h01 * (1 - dx) * dy + h11 * dx * dy;
  };
}
