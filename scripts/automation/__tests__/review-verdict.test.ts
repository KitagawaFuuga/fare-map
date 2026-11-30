import { describe, expect, it } from "vitest";
import {
  VERDICT_JSON_SCHEMA,
  findingsMarkdown,
  nextAction,
} from "@/scripts/automation/review-verdict";

const finding = (severity: "important" | "minor", summary = "x") => ({
  severity,
  file: "lib/a.ts",
  summary,
});

describe("nextAction", () => {
  it("important が無ければ verdict が changes でも ready", () => {
    expect(
      nextAction({ verdict: "changes", findings: [finding("minor")] }, 1, 2),
    ).toBe("ready");
    expect(nextAction({ verdict: "approve", findings: [] }, 1, 2)).toBe(
      "ready",
    );
  });

  it("important があり1回目なら fix、2回目なら needs-human", () => {
    const raw = { verdict: "changes", findings: [finding("important")] };
    expect(nextAction(raw, 1, 2)).toBe("fix");
    expect(nextAction(raw, 2, 2)).toBe("needs-human");
  });

  it("壊れた出力は ready にせず needs-human", () => {
    for (const raw of [
      null,
      "approve",
      { verdict: "approve" },
      { verdict: "ok", findings: [] },
      {
        verdict: "approve",
        findings: [{ severity: "critical", file: "a", summary: "b" }],
      },
    ]) {
      expect(nextAction(raw, 1, 2)).toBe("needs-human");
    }
  });
});

describe("findingsMarkdown", () => {
  it("指摘を重さ・ファイル・内容の一覧にする", () => {
    const md = findingsMarkdown({
      verdict: "changes",
      findings: [finding("important", "範囲外の変更")],
    });
    expect(md).toContain("important");
    expect(md).toContain("lib/a.ts");
    expect(md).toContain("範囲外の変更");
  });

  it("壊れた入力は読めなかったと書く", () => {
    expect(findingsMarkdown(null)).toContain("読めなかった");
  });
});

describe("VERDICT_JSON_SCHEMA", () => {
  it("claude_args に単引用符で埋め込めるよう ' を含まない", () => {
    expect(JSON.stringify(VERDICT_JSON_SCHEMA)).not.toContain("'");
  });
});

describe("findingsMarkdown の表を崩さない", () => {
  it("内容の \\ と | をエスケープし、1行のまま列が増えない", () => {
    const md = findingsMarkdown({
      verdict: "changes",
      findings: [{ severity: "minor", file: "a", summary: "x\\|y|z" }],
    });
    const row = md.split("\n")[2] ?? "";
    // 区切りの | は、直前の \ が偶数個（0個を含む）のものだけを数える
    const separators = [...row.matchAll(/(\\*)\|/g)].filter(
      (m) => (m[1] ?? "").length % 2 === 0,
    );
    expect(separators).toHaveLength(4);
  });
});
