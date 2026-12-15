// 所要時間の見積もり・表示用の文字・班の色など（画面に依存しない部分）。

/** 移動手段。速さは信号や駐車も含めたおおよその平均。 */
export const MODES = {
  walking: { label: "徒歩", kmh: 4 },
  bicycling: { label: "自転車", kmh: 12 },
  driving: { label: "車", kmh: 20 },
};

/**
 * 雪道・凍結への慣れ。ルートの選び方と、所要時間の見積もりを変える。
 *   cls    道の種類ごとの「走りにくさ」（1m を何m分とみなすか）。並びは roads.js の道の種類
 *          （幹線道路・地域の主な道・生活道路・狭い道/未舗装・歩道/小道・階段）
 *   bridge 橋（凍りやすい）に掛ける倍率
 *   grade  坂の急さ（%）が from を超えた分、1% ごとに per だけ走りにくくする（上限 +3）
 *   speed  所要時間の見積もりで、ふだんの速さに掛ける倍率
 * 「慣れている」はすべて 1 で、雪のないときと同じいちばん短い道のりになる。
 */
export const SNOW_LEVELS = {
  beginner: { label: "不慣れ", cls: [1, 1.3, 1.8, 3, 1.6, 4], bridge: 1.3, grade: { from: 4, per: 0.15 }, speed: 0.7 },
  normal: { label: "普通", cls: [1, 1.1, 1.3, 1.8, 1.3, 2], bridge: 1.1, grade: { from: 6, per: 0.06 }, speed: 0.85 },
  expert: { label: "慣れている", cls: [1, 1, 1, 1, 1, 1], bridge: 1, grade: null, speed: 1 },
};
export const DEFAULT_SNOW = "normal";

/** 道の種類 c（下位3ビット。8 は橋の印）と坂 grade（%）の道を、雪道の慣れ level で通るときの倍率。 */
export function snowFactor(level, c, grade = 0) {
  const s = SNOW_LEVELS[level] ?? SNOW_LEVELS.expert;
  let f = s.cls[c & 7] ?? 1;
  if (c & 8) f *= s.bridge;
  if (s.grade && grade > s.grade.from) f *= 1 + Math.min(3, (grade - s.grade.from) * s.grade.per);
  return f;
}

/** 雪道の慣れによる速さの倍率。 */
export const snowSpeed = (level) => (SNOW_LEVELS[level] ?? SNOW_LEVELS.expert).speed;

/**
 * 直線距離から道のりを見積もる係数（道は直線より長い）。道に沿って計算したときは 1 を使う。
 * 小諸市の道路網で確かめると、道に沿った距離は直線の平均1.4倍ほどだった。
 */
export const ROAD_FACTOR = 1.3;

export const MAX_TEAMS = 20;

/**
 * 距離（m）と寄る数から、所要時間（分）の目安を出す。factor は距離に掛ける係数。
 * snow（雪道の慣れ）を渡すと、その分ゆっくり進むとみなす。
 */
export function estimateMinutes(distanceM, stopCount, mode, workMin, factor = ROAD_FACTOR, snow = "expert") {
  const kmh = (MODES[mode]?.kmh ?? MODES.walking.kmh) * snowSpeed(snow);
  return (distanceM * factor) / 1000 / kmh * 60 + stopCount * workMin;
}

/** 1か所の作業時間を、同じ時間で進める距離（m、係数を掛ける前）に換算する。班の釣り合いに使う。 */
export function stopCostMeters(mode, workMin, factor = ROAD_FACTOR) {
  const kmh = MODES[mode]?.kmh ?? MODES.walking.kmh;
  return (workMin / 60) * kmh * 1000 / factor;
}

export function formatDuration(min) {
  const m = Math.max(0, Math.round(min / 5) * 5);
  if (m < 60) return `約${Math.max(5, m)}分`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `約${h}時間${r}分` : `約${h}時間`;
}

/** 距離（m）を、道のり（km）として表す。 */
export function formatRoadKm(distanceM, factor = ROAD_FACTOR) {
  return `約${((distanceM * factor) / 1000).toFixed(1)}km`;
}

const COLORS = ["#145DA0", "#C2185B", "#2E7D32", "#E65100", "#6A1B9A", "#00838F", "#AD1457", "#5D4037"];
export function teamColor(i) {
  return i < COLORS.length ? COLORS[i] : `hsl(${(i * 47) % 360} 65% 38%)`;
}

/**
 * 班ごとの担当量。factor は班の重さに掛ける係数（大きいほど、その班に割り当てる掲示場が少なくなる）。
 * 高齢の方の班は「少なめ」、慣れた班は「多め」にする。
 */
export const LOADS = {
  light: { label: "少なめ", factor: 1.5 },
  normal: { label: "普通", factor: 1 },
  heavy: { label: "多め", factor: 0.7 },
};
export const loadFactor = (load) => LOADS[load]?.factor ?? 1;

export function teamName(i, total) {
  return total > 1 ? `${i + 1}班` : "ルート";
}

/** 班のルートを、メッセージで送れる文字にする。 */
export function routeText({ title, boards, distance, minutes, done = {}, factor = ROAD_FACTOR }) {
  const lines = [`${title}（${boards.length}か所・${formatRoadKm(distance, factor)}・${formatDuration(minutes)}）`];
  boards.forEach((b, i) => {
    const place = b.address ? `（${b.address}）` : "";
    lines.push(`${done[b.number] ? "✓" : `${i + 1}.`} ${b.number} ${b.name}${place}`);
    lines.push(`   https://www.google.com/maps/search/?api=1&query=${b.lat},${b.lon}`);
  });
  return lines.join("\n");
}

/** 並び numbers のうち、まだ貼っていないものを順に返す。 */
export function remaining(numbers, done) {
  return numbers.filter((n) => !done[n]);
}
