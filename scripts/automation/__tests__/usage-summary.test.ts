import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  deniedTargets,
  denials,
  finalText,
  usageRow,
} from "@/scripts/automation/usage-summary";

describe("usageRow", () => {
  it("最後の result からターン数とトークン数を表の1行にする", () => {
    const messages = [
      { type: "system", subtype: "init" },
      { type: "assistant", message: { content: [] } },
      {
        type: "result",
        subtype: "success",
        num_turns: 12,
        duration_ms: 95_000,
        usage: {
          input_tokens: 1200,
          output_tokens: 3400,
          cache_read_input_tokens: 50_000,
          cache_creation_input_tokens: 8000,
        },
      },
    ];
    expect(usageRow("fix", messages)).toBe(
      "| fix | success | 12 | 1,200 | 3,400 | 50,000 | 8,000 | 95 |",
    );
  });

  it("result が無い・形の違う記録は、読めなかったと書く", () => {
    expect(usageRow("review1", [])).toBe(
      "| review1 | 記録なし | - | - | - | - | - | - |",
    );
    expect(usageRow("review1", null)).toBe(
      "| review1 | 記録なし | - | - | - | - | - | - |",
    );
  });
});

describe("denials", () => {
  const result = (permission_denials: unknown) => [
    { type: "system", subtype: "init" },
    { type: "result", subtype: "success", permission_denials },
  ];

  it("拒否の数と、そのうちファイルを読む道具（Read・Grep・Glob）の数を数える", () => {
    expect(
      denials(
        result([
          { tool_name: "Read", tool_input: { file_path: "/x" } },
          { tool_name: "Grep", tool_input: {} },
          { tool_name: "Glob", tool_input: {} },
          { tool_name: "WebFetch", tool_input: { url: "https://a" } },
          { tool_name: "Bash", tool_input: { command: "ls" } },
        ]),
      ),
    ).toEqual({ all: 5, fileRead: 3 });
  });

  it("拒否が無ければ 0（WebFetch だけの拒否は読み取りの失敗に数えない）", () => {
    expect(denials(result([]))).toEqual({ all: 0, fileRead: 0 });
    expect(denials(result([{ tool_name: "WebFetch" }]))).toEqual({
      all: 1,
      fileRead: 0,
    });
  });

  it("result が無い・拒否の項目が無い記録は null（読めたかどうか分からない）", () => {
    expect(denials([])).toBeNull();
    expect(denials(null)).toBeNull();
    expect(denials(result(undefined))).toBeNull();
  });

  it("result が複数あれば最後のものを使う", () => {
    expect(
      denials([
        { type: "result", permission_denials: [{ tool_name: "Read" }] },
        { type: "result", permission_denials: [] },
      ]),
    ).toEqual({ all: 0, fileRead: 0 });
  });

  it("形の違う要素は数えるが、読み取りの道具には数えない", () => {
    expect(
      denials(result(["Read", { tool_name: 1 }, { tool_name: "Read" }])),
    ).toEqual({ all: 3, fileRead: 1 });
  });
});

describe("--file-read-denials", () => {
  const run = (path: string) =>
    execFileSync(
      process.execPath,
      [
        "--no-warnings",
        "scripts/automation/usage-summary.ts",
        "--file-read-denials",
        path,
      ],
      { encoding: "utf8" },
    ).trim();
  const dir = mkdtempSync(join(tmpdir(), "usage-"));
  const file = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, body);
    return p;
  };

  it("読み取りの拒否の数を出す", () => {
    expect(
      run(
        file(
          "a.json",
          JSON.stringify([
            {
              type: "result",
              permission_denials: [
                { tool_name: "Grep" },
                { tool_name: "WebFetch" },
              ],
            },
          ]),
        ),
      ),
    ).toBe("1");
    expect(
      run(
        file(
          "b.json",
          JSON.stringify([{ type: "result", permission_denials: [] }]),
        ),
      ),
    ).toBe("0");
  });

  it("--final-text は最後の報告の本文を出し、読めない記録は空", () => {
    const final = (p: string) =>
      execFileSync(
        process.execPath,
        [
          "--no-warnings",
          "scripts/automation/usage-summary.ts",
          "--final-text",
          p,
        ],
        { encoding: "utf8" },
      );
    expect(
      final(
        file(
          "f.json",
          JSON.stringify([{ type: "result", result: "直せなかった" }]),
        ),
      ),
    ).toBe("直せなかった");
    expect(final(join(dir, "none.json"))).toBe("");
  });

  it("ファイルが無い・空のパス・壊れた JSON は unknown", () => {
    expect(run(join(dir, "none.json"))).toBe("unknown");
    expect(run("")).toBe("unknown");
    expect(run(file("c.json", "{"))).toBe("unknown");
  });
});

describe("deniedTargets", () => {
  const run = (permission_denials: unknown[]) =>
    deniedTargets([{ type: "result", permission_denials }]);

  it("道具ごとに対象を出し、Bash はコマンドを出す", () => {
    expect(
      run([
        { tool_name: "Read", tool_input: { file_path: "/a/b" } },
        { tool_name: "Bash", tool_input: { command: "cd /x && git status" } },
        { tool_name: "WebFetch", tool_input: { url: "https://e.com" } },
      ]),
    ).toBe(
      "- Read `/a/b`\n- Bash `cd /x && git status`\n- WebFetch `https://e.com`",
    );
  });

  it("改行とバッククォートを空白にし、200字で切る", () => {
    const out = run([
      {
        tool_name: "Bash",
        tool_input: { command: `a\`b\nc${"x".repeat(300)}` },
      },
    ]);
    expect(out).toBe(`- Bash \`a b c${"x".repeat(195)}\``);
  });
});

describe("finalText", () => {
  it("最後の result の本文を、上限の長さで切って返す", () => {
    const messages = [
      { type: "result", result: "古い" },
      { type: "result", result: "commit できませんでした" },
    ];
    expect(finalText(messages, 100)).toBe("commit できませんでした");
    expect(finalText(messages, 6)).toBe("commit");
  });

  it("result が無い・本文が文字列でないときは空", () => {
    expect(finalText([], 100)).toBe("");
    expect(finalText([{ type: "result", result: 1 }], 100)).toBe("");
    expect(finalText(null, 100)).toBe("");
  });
});
