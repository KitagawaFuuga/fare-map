import { describe, expect, it } from "vitest";
import {
  aiPrStats,
  statsMarkdown,
  type AiPr,
} from "@/scripts/automation/ai-pr-stats";

const SLUG = "fare-map-bot";
const since = new Date("2026-11-01T00:00:00Z");
const pr = (
  state: AiPr["state"],
  labels: string[],
  author = `app/${SLUG}`,
  createdAt = "2026-11-10T00:00:00Z",
): AiPr => ({ number: 1, author, state, labels, createdAt });

describe("aiPrStats", () => {
  it("種類ごとに数え、merge 率は merge 済み ÷（merge 済み＋閉じた）", () => {
    const rows = aiPrStats(
      [
        pr("MERGED", ["type:performance"]),
        pr("MERGED", ["type:performance"]),
        pr("CLOSED", ["type:performance"]),
        pr("OPEN", ["type:performance", "needs-human"]),
      ],
      SLUG,
      since,
    );
    expect(rows).toEqual([
      {
        type: "type:performance",
        opened: 4,
        merged: 2,
        closedUnmerged: 1,
        needsHuman: 1,
        mergeRate: 2 / 3,
      },
    ]);
  });

  it("App 以外の PR と、期間より前の PR は数えない", () => {
    const rows = aiPrStats(
      [
        pr("MERGED", ["bug"], "KitagawaFuuga"),
        pr("MERGED", ["bug"], `app/${SLUG}`, "2026-10-01T00:00:00Z"),
      ],
      SLUG,
      since,
    );
    expect(rows).toEqual([]);
  });

  it("開いている PR だけの種類は merge 率が null", () => {
    expect(
      aiPrStats([pr("OPEN", ["dependencies"])], SLUG, since)[0]?.mergeRate,
    ).toBeNull();
  });

  it("既存のラベル（bug・dependencies・documentation）も種類として数え、種類の無い PR は「なし」", () => {
    const types = aiPrStats(
      [
        pr("MERGED", ["bug"]),
        pr("MERGED", ["documentation"]),
        pr("MERGED", ["source:ai"]),
      ],
      SLUG,
      since,
    ).map((r) => r.type);
    expect(types.sort()).toEqual(["bug", "documentation", "なし"].sort());
  });
});

describe("statsMarkdown", () => {
  it("表にし、merge 率は百分率、null は -", () => {
    const md = statsMarkdown([
      {
        type: "bug",
        opened: 3,
        merged: 2,
        closedUnmerged: 1,
        needsHuman: 0,
        mergeRate: 2 / 3,
      },
      {
        type: "dependencies",
        opened: 1,
        merged: 0,
        closedUnmerged: 0,
        needsHuman: 0,
        mergeRate: null,
      },
    ]);
    expect(md).toContain("| bug | 3 | 2 | 1 | 0 | 67% |");
    expect(md).toContain("| dependencies | 1 | 0 | 0 | 0 | - |");
  });

  it("PR が無ければそう書く", () => {
    expect(statsMarkdown([])).toContain("ありません");
  });
});

describe("App の名前の扱い", () => {
  it("slug と同じ名前の人の PR は数えない", () => {
    expect(aiPrStats([pr("MERGED", ["bug"], SLUG)], SLUG, since)).toEqual([]);
  });
});
