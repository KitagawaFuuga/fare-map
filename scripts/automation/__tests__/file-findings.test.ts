import { describe, expect, it } from "vitest";
import {
  FINDINGS_JSON_SCHEMA,
  labelsFor,
  toIssues,
} from "@/scripts/automation/file-findings";

const finding = (over: Record<string, unknown> = {}) => ({
  title: "検索結果の表示が遅い",
  type: "performance",
  priority: "medium",
  problem: "LCP が 4.1 秒",
  where: "app/page.tsx",
  evidence: "Lighthouse の LCP 4.1 秒（基準 2.5 秒）",
  sources: ["https://web.dev/articles/lcp"],
  impact: "スマホで待たされる",
  priorityReason: "基準を大きく超える",
  ...over,
});

describe("toIssues", () => {
  it("優先度の高い順に max 件だけ Issue にする", () => {
    const issues = toIssues(
      {
        findings: [
          finding({ title: "低", priority: "low" }),
          finding({ title: "高", priority: "high" }),
          finding({ title: "中", priority: "medium" }),
        ],
      },
      2,
    );
    expect(issues.map((i) => i.title)).toEqual(["高", "中"]);
  });

  it("出典が空・http・URL でないものは捨てる", () => {
    const issues = toIssues(
      {
        findings: [
          finding({ title: "空", sources: [] }),
          finding({ title: "http", sources: ["http://web.dev/"] }),
          finding({ title: "文字", sources: ["web.dev のどこか"] }),
          finding({ title: "良い" }),
        ],
      },
      5,
    );
    expect(issues.map((i) => i.title)).toEqual(["良い"]);
  });

  it("本文はテンプレートと同じ見出しで、出典を含む", () => {
    const [issue] = toIssues({ findings: [finding()] }, 1);
    for (const heading of [
      "何が問題か",
      "どこで見つけたか",
      "根拠",
      "影響",
      "優先度とその理由",
      "出典",
    ]) {
      expect(issue?.body).toContain(`## ${heading}`);
    }
    expect(issue?.body).toContain("https://web.dev/articles/lcp");
  });

  it("壊れた入力と形の違う所見は捨てる", () => {
    expect(toIssues(null, 3)).toEqual([]);
    expect(toIssues({ findings: "x" }, 3)).toEqual([]);
    expect(
      toIssues({ findings: [finding({ priority: "urgent" })] }, 3),
    ).toEqual([]);
  });
});

describe("labelsFor", () => {
  it("種類は既存のラベル（bug・dependencies・documentation）か type:*、出どころは source:ai", () => {
    expect(labelsFor("dependencies", "high")).toEqual([
      "source:ai",
      "dependencies",
      "priority:high",
    ]);
    expect(labelsFor("bug", "low")).toEqual([
      "source:ai",
      "bug",
      "priority:low",
    ]);
    expect(labelsFor("docs", "medium")).toEqual([
      "source:ai",
      "documentation",
      "priority:medium",
    ]);
    expect(labelsFor("tests", "medium")).toEqual([
      "source:ai",
      "type:tests",
      "priority:medium",
    ]);
  });
});

describe("FINDINGS_JSON_SCHEMA", () => {
  it("claude_args に単引用符で埋め込めるよう ' を含まない", () => {
    expect(JSON.stringify(FINDINGS_JSON_SCHEMA)).not.toContain("'");
  });
});
