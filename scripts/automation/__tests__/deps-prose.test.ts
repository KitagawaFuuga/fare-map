import { describe, expect, it } from "vitest";
import { proseOrNull } from "@/scripts/automation/deps-prose";

const prose = { summary: "eslint を 9.1 から 9.2 に上げる更新です。" };
const okReview = { consistent: true, overclaims: [] };

describe("proseOrNull", () => {
  it("形が合い、レビューが食い違い無し・言い過ぎ無しなら summary を返す", () => {
    expect(proseOrNull(prose, okReview)).toBe(prose.summary);
  });

  it("schema に合わない・consistent が false・overclaims がある AI の出力は null", () => {
    const badProse: unknown[] = [
      null,
      "文字列",
      {},
      { summary: 1 },
      { summary: "x", extra: "y" },
    ];
    for (const p of badProse) expect(proseOrNull(p, okReview)).toBeNull();
    const badReview: unknown[] = [
      null,
      { consistent: false, overclaims: [] },
      { consistent: true, overclaims: ["安全と言い切っている"] },
      { consistent: true },
      { consistent: "true", overclaims: [] },
      { consistent: true, overclaims: [1] },
      { consistent: true, overclaims: [], extra: 1 },
    ];
    for (const r of badReview) expect(proseOrNull(prose, r)).toBeNull();
  });

  it("空白だけの summary は null", () => {
    expect(proseOrNull({ summary: "  \n" }, okReview)).toBeNull();
  });
});
