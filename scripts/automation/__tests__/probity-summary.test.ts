import { describe, expect, it } from "vitest";
import { probitySummary } from "@/scripts/automation/probity-summary";

const entry = (
  filePath: string,
  response: unknown,
  trace: unknown[] = [],
  pathKey = "file_path",
) =>
  JSON.stringify({
    datetime: "2026-12-04T00:00:00.000Z",
    request: {
      hook_event_name: "PreToolUse",
      tool_name: "Edit",
      tool_input: { [pathKey]: filePath },
    },
    response,
    trace,
  });

const deny = (reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: reason,
  },
});

// Probity の engine が残す trace の最後の1件
const evaluated = [
  {
    kind: "rule-evaluated",
    rule: "enforce-tdd",
    result: { kind: "violation" },
  },
];
const ruleFailed = [{ kind: "rule-failed", rule: "enforce-tdd", reason: "x" }];

describe("probitySummary", () => {
  it("ログが無ければ、呼ばれなかったか AUTOMATION_HOOKS_HOME が届いていないと書く", () => {
    expect(probitySummary(undefined)).toBe(
      "Probity: ログが無い（呼ばれなかった、または AUTOMATION_HOOKS_HOME が届いていない）",
    );
  });

  it("呼ばれた回数と止めた回数を数え、止めたファイルと理由を並べる", () => {
    const log = [
      entry("/repo/lib/a.ts", ""),
      entry("/repo/lib/b.ts", deny("no failing test"), evaluated),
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
        "- `/repo/lib/b.ts`（判定）: no failing test",
      ].join("\n"),
    );
  });

  it("止めた理由が判定か、規則の失敗か、Probity 自体の失敗かを trace から見分ける", () => {
    const log = [
      entry("/repo/lib/a.ts", deny("violation"), evaluated),
      entry("/repo/lib/b.ts", deny("rule error: auth"), ruleFailed),
      // 設定を読めないなど、規則に入る前の失敗は trace が空のまま止める
      entry("/repo/lib/c.ts", deny("Cannot find module")),
    ].join("\n");
    expect(probitySummary(log).split("\n").slice(2)).toEqual([
      "- `/repo/lib/a.ts`（判定）: violation",
      "- `/repo/lib/b.ts`（規則の失敗）: rule error: auth",
      "- `/repo/lib/c.ts`（Probity の失敗）: Cannot find module",
    ]);
  });

  it("判定役の出力を読めなかったときは、trace 上は判定でも「判定役の失敗」とする", () => {
    // 2026-12-04 の #77: 判定役がログインしておらず、この理由で全部止まった
    const log = [
      entry(
        "/repo/lib/a.ts",
        deny(
          "Probity: could not parse verdict from validator output: Not logged in",
        ),
        evaluated,
      ),
      entry(
        "/repo/lib/b.ts",
        deny("validator returned unexpected shape at kind: x"),
        evaluated,
      ),
      entry(
        "/repo/lib/c.ts",
        deny("no result message received: SDK query stream ended"),
        evaluated,
      ),
      // SDK が投げた失敗（判定役のプロセスが落ちた）も Probity の中で violation になる
      entry(
        "/repo/lib/e.ts",
        deny("Claude Code process exited with code 1"),
        evaluated,
      ),
      // 判定の文中に同じ語があっても、先頭でなければ判定のまま
      entry(
        "/repo/lib/d.ts",
        deny(
          "Probity: test says could not parse verdict from validator output",
        ),
        evaluated,
      ),
    ].join("\n");
    expect(probitySummary(log).split("\n").slice(2)).toEqual([
      "- `/repo/lib/a.ts`（判定役の失敗）: Probity: could not parse verdict from validator output: Not logged in",
      "- `/repo/lib/b.ts`（判定役の失敗）: validator returned unexpected shape at kind: x",
      "- `/repo/lib/c.ts`（判定役の失敗）: no result message received: SDK query stream ended",
      "- `/repo/lib/e.ts`（判定役の失敗）: Claude Code process exited with code 1",
      "- `/repo/lib/d.ts`（判定）: Probity: test says could not parse verdict from validator output",
    ]);
  });

  it("NotebookEdit のように notebook_path で渡されたパスも出す", () => {
    const log = entry("/repo/a.ipynb", deny("v"), evaluated, "notebook_path");
    expect(probitySummary(log)).toContain("- `/repo/a.ipynb`（判定）: v");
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
    expect(line.length).toBeLessThan(240);
  });
});
