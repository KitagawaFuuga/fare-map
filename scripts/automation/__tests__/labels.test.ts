import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Label = { name: string; color: string; description: string };

const labels = JSON.parse(
  readFileSync("scripts/automation/labels.json", "utf8"),
) as Label[];
const names = labels.map((l) => l.name);

describe("labels.json", () => {
  it("自動化のスクリプトとワークフローが使うラベルが全部ある", () => {
    for (const name of [
      "priority:high",
      "priority:medium",
      "priority:low",
      "type:performance",
      "type:design",
      "type:improvement",
      "type:tests",
      "bug",
      "dependencies",
      "documentation",
      "source:ai",
      "source:human",
      "auto:next",
      "auto:failed",
      "needs-human",
      "ready-to-merge",
    ]) {
      expect(names).toContain(name);
    }
  });

  it("色は6桁の16進で、名前は重ならない", () => {
    for (const l of labels) expect(l.color).toMatch(/^[0-9a-f]{6}$/);
    expect(new Set(names).size).toBe(names.length);
  });

  it("既存のラベル（bug・dependencies・documentation）は今の色のまま", () => {
    const color = (n: string) => labels.find((l) => l.name === n)?.color;
    expect(color("bug")).toBe("d73a4a");
    expect(color("dependencies")).toBe("0366d6");
    expect(color("documentation")).toBe("0075ca");
  });
});

describe(".claude/automation のプロンプト", () => {
  const dir = ".claude/automation";
  const prompts = [
    "research.md",
    "patrol.md",
    "fix.md",
    "review.md",
    "deps-summary.md",
    "deps-review.md",
  ];
  const read = (f: string) => readFileSync(`${dir}/${f}`, "utf8");

  it("巡回・修正・レビュー・Dependabot の説明のプロンプトと調べ方がそろっている", () => {
    expect(readdirSync(dir).sort()).toEqual([...prompts].sort());
  });

  it("プレースホルダは build-context が埋めるものだけ", () => {
    const allowed = new Set([
      "TOPIC",
      "MAX_FINDINGS",
      "EXISTING",
      "LESSONS",
      "DATA",
      "ISSUE",
      "ISSUE_CONTEXT",
      "FINDINGS",
      "PR",
      "ROUND",
    ]);
    for (const f of prompts) {
      for (const m of read(f).matchAll(/\{\{([A-Z_]+)\}\}/g)) {
        expect(allowed, `${f} の {{${m[1]}}}`).toContain(m[1]);
      }
    }
  });

  it("プロンプトに書いたラベル名は labels.json にある", () => {
    const pattern =
      /`((?:priority|type|source|auto):[a-z-]+|needs-human|ready-to-merge)`/g;
    for (const f of prompts) {
      for (const m of read(f).matchAll(pattern)) {
        expect(names, `${f} の ${m[1]}`).toContain(m[1]);
      }
    }
  });
});
