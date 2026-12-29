import { describe, expect, it } from "vitest";
import {
  BRACKETS,
  BRACKET_COLORS,
  bracketLabel,
  bracketOf,
  groupByBracket,
} from "@/lib/brackets";

describe("brackets", () => {
  it("境界値: 500 円は bracket 0、501 円は bracket 1", () => {
    expect(bracketOf(500)).toBe(0);
    expect(bracketOf(501)).toBe(1);
  });
  it("最大段階を超えた運賃は最後の bracket", () => {
    expect(bracketOf(99999)).toBe(BRACKETS.length);
  });
  it("色は段階数 + 1 個ある", () => {
    expect(BRACKET_COLORS).toHaveLength(BRACKETS.length + 1);
  });
  it("運賃が高い段階ほど色が暗い（順序のある量なので、色相が変わっても明るさは一方向に下げる）", () => {
    // sRGB の相対輝度（WCAG の定義）
    const luminance = (hex: string): number => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ls = BRACKET_COLORS.map(luminance);
    for (let i = 1; i < ls.length; i++) expect(ls[i]).toBeLessThan(ls[i - 1]!);
  });
  it("どの段階の色も地図の地色（#f8f4f0）と円の白い縁に対して 3:1 以上（WCAG 1.4.11 非テキストのコントラスト）", () => {
    const luminance = (hex: string): number => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string): number => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi! + 0.05) / (lo! + 0.05);
    };
    for (const hex of BRACKET_COLORS) {
      expect(contrast(hex, "#f8f4f0"), hex).toBeGreaterThanOrEqual(3);
      expect(contrast(hex, "#ffffff"), hex).toBeGreaterThanOrEqual(3);
    }
  });
  it("どの段階も赤がいちばん強い色（橙〜赤〜紫）で、背景地図の水域（青）や公園（緑）と色相が重ならない", () => {
    for (const hex of BRACKET_COLORS) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      expect(r, hex).toBeGreaterThan(g!);
      expect(r, hex).toBeGreaterThan(b!);
    }
  });
  it("隣の段階との色の差が、色覚の違い（P型・D型・T型）や白黒の見え方でも 6.5 以上ある", () => {
    type Vec = [number, number, number];
    const mul = (m: Vec[], v: Vec) =>
      m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as Vec;
    // 見え方の再現は Machado ほか（2009）の行列（重度 1.0）。線形の RGB に掛ける
    const views: Record<string, Vec[]> = {
      通常: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
      P型: [
        [0.152286, 1.052583, -0.204868],
        [0.114503, 0.786281, 0.099216],
        [-0.003882, -0.048116, 1.051998],
      ],
      D型: [
        [0.367322, 0.860646, -0.227968],
        [0.280085, 0.672501, 0.047413],
        [-0.01182, 0.04294, 0.968881],
      ],
      T型: [
        [1.255528, -0.076749, -0.178779],
        [-0.078411, 0.930809, 0.147602],
        [0.004733, 0.691367, 0.3039],
      ],
      白黒: [
        [0.2126, 0.7152, 0.0722],
        [0.2126, 0.7152, 0.0722],
        [0.2126, 0.7152, 0.0722],
      ],
    };
    const oklab = (hex: string, view: Vec[]): Vec => {
      const linear = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as Vec;
      const lms = mul(
        [
          [0.4122214708, 0.5363325363, 0.0514459929],
          [0.2119034982, 0.6806995451, 0.1073969566],
          [0.0883024619, 0.2817188376, 0.6299787005],
        ],
        mul(view, linear).map((x) => Math.max(0, x)) as Vec,
      ).map(Math.cbrt) as Vec;
      return mul(
        [
          [0.2104542553, 0.793617785, -0.0040720468],
          [1.9779984951, -2.428592205, 0.4505937099],
          [0.0259040371, 0.7827717662, -0.808675766],
        ],
        lms,
      );
    };
    for (const [name, view] of Object.entries(views)) {
      const labs = BRACKET_COLORS.map((hex) => oklab(hex, view));
      for (let i = 1; i < labs.length; i++) {
        const [a, b] = [labs[i - 1]!, labs[i]!];
        const diff = 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        expect(
          diff,
          `${name}: ${BRACKET_COLORS[i - 1]} と ${BRACKET_COLORS[i]}`,
        ).toBeGreaterThanOrEqual(6.5);
      }
    }
  });
  it("駅を運賃の段階ごとにまとめ、安い段階から並べる（駅のない段階は出さず、段階内の順は保つ）", () => {
    const stations = [
      { name: "A", bracket: 2 },
      { name: "B", bracket: 0 },
      { name: "C", bracket: 2 },
      { name: "D", bracket: 0 },
    ];
    expect(groupByBracket(stations)).toEqual([
      { bracket: 0, stations: [stations[1], stations[3]] },
      { bracket: 2, stations: [stations[0], stations[2]] },
    ]);
  });
  it("ラベルが生成される", () => {
    expect(bracketLabel(0)).toBe("〜500円");
    expect(bracketLabel(BRACKETS.length)).toBe("5000円超");
  });
});
