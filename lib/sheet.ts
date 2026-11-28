export type SheetState = "collapsed" | "half" | "full";

const ORDER: SheetState[] = ["collapsed", "half", "full"];

export function sheetNext(current: SheetState, dir: "up" | "down"): SheetState {
  const i = ORDER.indexOf(current) + (dir === "up" ? 1 : -1);
  // 端を越えた先（-1 と 3）は無いので、今の状態のまま
  return ORDER[i] ?? current;
}
