export const BRACKETS = [500, 1000, 1500, 2000, 3000, 5000] as const;

// 橙 → 赤 → 濃い紫（安い = 淡い → 高い = 濃い）。運賃の段階は順序のある量なので、明るさを一方向に下げて
// 順序を表し、色相も少しずつ動かして隣の段階との差を広げる（決定 0017）。背景地図（liberty）の
// 水域の青・公園の緑とは重ならない。円は駅の位置と段階を読む図形なので、いちばん淡い色でも
// 地色（#f8f4f0）と円の白い縁に対して 3:1 以上にする（WCAG 1.4.11）。
// 色覚の違いや白黒でも隣と見分けられることをテストで確かめているので、1色だけを変えない
export const BRACKET_COLORS = [
  "#de673b",
  "#c65141",
  "#ab3b42",
  "#8d243f",
  "#69173d",
  "#460b34",
  "#260224",
] as const;

// 運賃 → 色の添字。BRACKETS の上限を超えた場合は末尾（いちばん濃い色）を指すので、
// BRACKET_COLORS は BRACKETS より 1 要素多い。
export function bracketOf(fare: number): number {
  const i = BRACKETS.findIndex((max) => fare <= max);
  return i === -1 ? BRACKETS.length : i;
}

export function bracketLabel(i: number): string {
  const max = BRACKETS[i];
  if (max === undefined) return `${BRACKETS[BRACKETS.length - 1] ?? 0}円超`;
  return `〜${max}円`;
}

// 一覧を段階ごとの見出しで区切るため（見出しが凡例を兼ねる）。駅のない段階は見出しも出さない
export function groupByBracket<T extends { bracket: number }>(
  stations: T[],
): { bracket: number; stations: T[] }[] {
  const groups = new Map<number, T[]>();
  for (const s of stations)
    groups.set(s.bracket, [...(groups.get(s.bracket) ?? []), s]);
  return [...groups]
    .sort(([a], [b]) => a - b)
    .map(([bracket, stations]) => ({ bracket, stations }));
}
