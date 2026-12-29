import { describe, expect, it } from "vitest";
import { boundsOf, haversineKm } from "@/lib/geo";

describe("haversineKm", () => {
  it("東京駅-新宿駅間が約6.5kmになる", () => {
    const tokyo = { lat: 35.681236, lng: 139.767125 };
    const shinjuku = { lat: 35.690921, lng: 139.700258 };
    const km = haversineKm(tokyo, shinjuku);
    expect(km).toBeGreaterThan(5.5);
    expect(km).toBeLessThan(7.5);
  });

  it.each([
    ["緯度だけ1度", { lat: 1, lng: 0 }, 111.195],
    ["赤道上で経度だけ1度", { lat: 0, lng: 1 }, 111.195],
    ["地球の反対側", { lat: 0, lng: 180 }, 20015.087],
  ])("%sの距離は大圏距離になる", (_label, b, km) => {
    expect(haversineKm({ lat: 0, lng: 0 }, b)).toBeCloseTo(km, 3);
  });

  // 丸めで h が 1 をわずかに超え、Math.asin が NaN を返していた組（ほぼ裏側どうし）
  it.each([
    [
      { lat: 61.452375054359436, lng: -12.111268043518066 },
      { lat: -61.45237472741902, lng: 167.88873164237057 },
    ],
    [
      { lat: -59.58514451980591, lng: -106.26597762107849 },
      { lat: 59.58514471512014, lng: 73.73402213238096 },
    ],
  ])("ほぼ裏側どうしの2点 %o と %o は NaN にならず半周を返す", (a, b) => {
    expect(haversineKm(a, b)).toBeCloseTo(20015.087, 0);
  });

  it("同一点は 0 を返す", () => {
    const p = { lat: 35, lng: 139 };
    expect(haversineKm(p, p)).toBe(0);
  });
});

describe("boundsOf", () => {
  it("全点を囲む [[西, 南], [東, 北]] を返す", () => {
    expect(
      boundsOf([
        { lat: 33.87, lng: 130.77 },
        { lat: 33.86, lng: 130.75 },
        { lat: 33.88, lng: 130.76 },
      ]),
    ).toEqual([
      [130.75, 33.86],
      [130.77, 33.88],
    ]);
  });

  it("点が無ければ null（到達駅が0件なら地図を動かさない）", () => {
    expect(boundsOf([])).toBeNull();
  });
});
