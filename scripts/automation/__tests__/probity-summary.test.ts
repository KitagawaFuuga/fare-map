import { describe, expect, it } from "vitest";
import { probitySummary } from "@/scripts/automation/probity-summary";

const entry = (filePath: string, response: unknown) =>
  JSON.stringify({
    datetime: "2026-12-04T00:00:00.000Z",
    request: {
      hook_event_name: "PreToolUse",
      tool_name: "Edit",
      tool_input: { file_path: filePath },
    },
    response,
    trace: [],
  });

const deny = (reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: reason,
  },
});

describe("probitySummary", () => {
  it("ログが無ければ、呼ばれなかったと書く", () => {
    expect(probitySummary(undefined)).toBe(
      "Probity: 呼ばれなかった（ログが無い）",
    );
  });

  it("呼ばれた回数と止めた回数を数え、止めたファイルと理由を並べる", () => {
    const log = [
      entry("/repo/lib/a.ts", ""),
      entry("/repo/lib/b.ts", deny("no failing test")),
      entry("/repo/lib/__tests__/b.test.ts", ""),
      // deny 以外の判断（allow など）は止めたに数えない
      entry("/repo/lib/c.ts", {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
        },
      }),
    ].join("\n");
    expect(probitySummary(log)).toBe(
      [
        "Probity: 呼ばれた 4 回・止めた 1 回",
        "",
        "- `/repo/lib/b.ts`: no failing test",
      ].join("\n"),
    );
  });

  it("理由の改行・バッククォートは空白にし、200字で切る。壊れた行は数えない", () => {
    const log = [
      entry(
        "/repo/lib/x.ts",
        deny("rule error:\n`auth` failed" + "y".repeat(300)),
      ),
      "{broken",
      "",
    ].join("\n");
    const out = probitySummary(log);
    expect(out.split("\n")[0]).toBe("Probity: 呼ばれた 1 回・止めた 1 回");
    const line = out.split("\n")[2] ?? "";
    expect(line).not.toMatch(/\n|`auth`/);
    expect(line).toContain("rule error:  auth  failed");
    expect(line.length).toBeLessThan(230);
  });
});
