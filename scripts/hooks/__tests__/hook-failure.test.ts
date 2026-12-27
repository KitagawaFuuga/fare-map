import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");

type Handler = { command: string; onFailure?: string };
type Settings = { hooks: { PreToolUse: { hooks: Handler[] }[] } };

describe(".claude/settings.json: 止める役のフックは、壊れたときも止める", () => {
  const settings = JSON.parse(
    readFileSync(path.join(ROOT, ".claude/settings.json"), "utf8"),
  ) as Settings;
  const handlers = settings.hooks.PreToolUse.flatMap((m) => m.hooks);

  it.each(["probity", "guard-shell-writes"])(
    "%s は onFailure が block",
    (name) => {
      const handler = handlers.find((h) => h.command.includes(name));
      expect(handler?.onFailure).toBe("block");
    },
  );
});

describe("guard-shell-writes: フックとして動かしたときの終わり方", () => {
  const run = (input: string) =>
    spawnSync(
      process.execPath,
      ["--no-warnings", path.join(ROOT, "scripts/hooks/guard-shell-writes.ts")],
      {
        input,
        encoding: "utf8",
        env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT },
      },
    );
  const call = (command: string) => JSON.stringify({ tool_input: { command } });

  it("入力が読めないときは、理由を stderr に出して 1 で終わる", () => {
    const r = run("{");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("guard-shell-writes:");
    expect(r.stdout).toBe("");
  });

  it("対象を書き換えないコマンドは、何も出さずに 0 で終わる", () => {
    const r = run(call("git status"));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("対象を書き換えるコマンドは、deny を返して 0 で終わる", () => {
    const r = run(call("sed -i 's/a/b/' lib/geo.ts"));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('"permissionDecision":"deny"');
  });
});
