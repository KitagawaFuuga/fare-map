export const BRACKETS = [500, 1000, 1500, 2000, 3000, 5000] as const;

// 橙〜茶の1色相の濃淡（安い = 淡い → 高い = 濃い）。運賃の段階は順序のある量なので、
// 虹色だと順序が読めない。背景地図（liberty）の水域の青・公園の緑と重ならない暖色にし、
// 明るさは「相対輝度 + 0.05」がほぼ等比になるように下げた。円は駅の位置と段階を読む図形なので、
// いちばん淡い色でも地色（#f8f4f0）と円の白い縁に対して 3:1 以上にする（WCAG 1.4.11）。
// これより淡くすると 3:1 を割るため、淡い端は #c67430 で止め、濃い端（#5a1300）との間を詰めた
export const BRACKET_COLORS = [
  "#c67430",
  "#bb6108",
  "#aa4c00",
  "#993e00",
  "#843000",
  "#702200",
  "#5a1300",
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
