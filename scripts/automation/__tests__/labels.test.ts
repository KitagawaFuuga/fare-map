import { readFileSync } from "node:fs";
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
