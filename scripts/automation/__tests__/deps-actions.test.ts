import { describe, expect, it, vi } from "vitest";
import {
  changedActions,
  checkActionCommit,
} from "@/scripts/automation/deps-actions";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const WF = ".github/workflows/ci.yml";

const wf = (...lines: string[]) =>
  `jobs:\n  x:\n    steps:\n${lines.join("\n")}\n`;

describe("changedActions", () => {
  it("ハッシュ固定の更新を拾い、# v3 のコメントは無視する", () => {
    const base = { [WF]: wf(`      - uses: actions/checkout@${A} # v3`) };
    const head = { [WF]: wf(`      - uses: actions/checkout@${B} # v4`) };
    expect(changedActions(base, head)).toEqual({
      changes: [{ repo: "actions/checkout", fromSha: A, toSha: B }],
      problems: [],
    });
  });

  it("変わっていない SHA は拾わない", () => {
    const f = { [WF]: wf(`      - uses: actions/checkout@${A}`) };
    expect(changedActions(f, f)).toEqual({ changes: [], problems: [] });
  });

  it("./ で始まるローカルの uses は対象外にする", () => {
    const head = {
      [WF]: wf(
        "      - uses: ./.github/workflows/x.yml",
        "      - uses: ./.github/actions/y",
      ),
    };
    expect(changedActions({}, head)).toEqual({ changes: [], problems: [] });
  });

  it("docker:// とタグ・ブランチ・短い SHA で指した uses は problems に積む", () => {
    const head = {
      [WF]: wf(
        "      - uses: docker://alpine:3",
        "      - uses: actions/checkout@v4",
        "      - uses: actions/setup-node@main",
        "      - uses: actions/cache@abc1234",
      ),
    };
    const r = changedActions({}, head);
    expect(r.changes).toEqual([]);
    expect(r.problems).toHaveLength(4);
  });

  it("repo の形が不正な uses は problems に積む", () => {
    const head = { [WF]: wf(`      - uses: bad owner/repo@${A}`) };
    const r = changedActions({}, head);
    expect(r.changes).toEqual([]);
    expect(r.problems).toHaveLength(1);
  });

  it("base 側の不正な uses は problems に積まない", () => {
    const base = { [WF]: wf("      - uses: actions/checkout@v4") };
    expect(changedActions(base, {})).toEqual({ changes: [], problems: [] });
  });

  it("再利用ワークフローの uses も拾う", () => {
    const base = {
      [WF]: wf(`    uses: o/r/.github/workflows/x.yml@${A}`),
    };
    const head = {
      [WF]: wf(`    uses: o/r/.github/workflows/x.yml@${B}`),
    };
    expect(changedActions(base, head).changes).toEqual([
      { repo: "o/r", fromSha: A, toSha: B },
    ]);
  });

  it("引用符つきの値とコメントを読める", () => {
    const base = { [WF]: wf(`      - uses: 'o/r@${A}'`) };
    const head = {
      [WF]: wf(
        `      - uses: "o/r@${B}" # v2`,
        `        uses: 'o/s@${C}'   # x`,
      ),
    };
    const r = changedActions(base, head);
    expect(r.problems).toEqual([]);
    expect(r.changes).toEqual([
      { repo: "o/r", fromSha: A, toSha: B },
      { repo: "o/s", fromSha: null, toSha: C },
    ]);
  });

  it("${{ }} の値は problems に積む", () => {
    const head = { [WF]: wf("      - uses: ${{ inputs.action }}@" + A) };
    const r = changedActions({}, head);
    expect(r.changes).toEqual([]);
    expect(r.problems).toHaveLength(1);
  });

  it("値が空や複数行の uses は problems に積む", () => {
    const head = { [WF]: wf("      - uses: >-", "          o/r@" + A) };
    const r = changedActions({}, head);
    expect(r.problems).toHaveLength(1);
  });

  it("base に複数の SHA があるときは fromSha を null にする", () => {
    const base = {
      [WF]: wf(`      - uses: o/r@${A}`, `      - uses: o/r@${B}`),
    };
    const head = { [WF]: wf(`      - uses: o/r@${C}`) };
    expect(changedActions(base, head).changes).toEqual([
      { repo: "o/r", fromSha: null, toSha: C },
    ]);
  });

  it("base に無い repo は fromSha が null になる", () => {
    const head = { [WF]: wf(`      - uses: o/r@${A}`) };
    expect(changedActions({}, head).changes).toEqual([
      { repo: "o/r", fromSha: null, toSha: A },
    ]);
  });

  it("複数ファイルの同じ変更は1件にまとめ、repo と toSha で並べる", () => {
    const base = {
      "a.yml": wf(`      - uses: z/z@${A}`, `      - uses: b/b@${A}`),
      "b.yml": wf(`      - uses: z/z@${A}`),
    };
    const head = {
      "a.yml": wf(`      - uses: z/z@${B}`, `      - uses: b/b@${C}`),
      "b.yml": wf(`      - uses: z/z@${B}`),
    };
    expect(changedActions(base, head).changes).toEqual([
      { repo: "b/b", fromSha: A, toSha: C },
      { repo: "z/z", fromSha: A, toSha: B },
    ]);
  });

  it("problems に埋め込む値は 80 文字までに切る", () => {
    const long = "x".repeat(300);
    const head = { [WF]: wf(`      - uses: o/r@${long}`) };
    const r = changedActions({}, head);
    expect(r.problems).toHaveLength(1);
    const embedded = /: (".*")$/.exec(r.problems[0] ?? "")?.[1] ?? "";
    expect(embedded.length).toBeGreaterThan(0);
    expect(embedded.length).toBeLessThanOrEqual(82);
  });

  it("tripwire の problems も値を 80 文字までに切る", () => {
    const long = "x".repeat(300);
    const head = { [WF]: wf(`      - { uses: o/r@${long} }`) };
    const r = changedActions({}, head);
    expect(r.problems).toHaveLength(1);
    const embedded = /: (".*")$/.exec(r.problems[0] ?? "")?.[1] ?? "";
    expect(embedded.length).toBeGreaterThan(0);
    expect(embedded.length).toBeLessThanOrEqual(82);
  });

  it("全行コメントの uses: は head にあっても problems に積まない", () => {
    const head = {
      [WF]: wf("# 部品（uses:）は SHA で固定する", "      # - uses: o/r@v1"),
    };
    expect(changedActions({}, head)).toEqual({ changes: [], problems: [] });
  });

  it("CR だけの改行の後ろの uses も別の行として読み、前のコメント行に隠れない", () => {
    const head = {
      [WF]: `jobs:\n  x:\n    steps:\n      # c\r      - uses: actions/checkout@${B}\n`,
    };
    expect(changedActions({}, head).changes).toEqual([
      { repo: "actions/checkout", fromSha: null, toSha: B },
    ]);
  });

  it("空白とタブ以外（NBSP など）の後ろの # はコメントとみなさず、uses: があれば problems に積む", () => {
    const head = { [WF]: wf(`\u00a0# - uses: o/r@${B}`) };
    expect(changedActions({}, head).problems).toHaveLength(1);
  });

  it("末尾コメントつきのフロー形式 uses は problems に積む", () => {
    const head = { [WF]: wf(`      - { uses: o/r@${B} } # c`) };
    expect(changedActions({}, head).problems).toHaveLength(1);
  });

  describe("ブロック形式以外の uses は人に回す", () => {
    const forms = [
      `      - { name: a, uses: o/r@${B} }`,
      `    steps: [{ uses: o/r@${B} }]`,
      `      "uses": o/r@${B}`,
      `      'uses': o/r@${B}`,
    ];
    it.each(forms)("head にあれば problems に積む: %s", (line) => {
      const r = changedActions({}, { [WF]: wf(line) });
      expect(r.changes).toEqual([]);
      expect(r.problems).toHaveLength(1);
    });
    it.each(forms)("base にあっても problems に積まない: %s", (line) => {
      expect(changedActions({ [WF]: wf(line) }, {})).toEqual({
        changes: [],
        problems: [],
      });
    });
  });
});

const NOW = new Date("2026-12-05T00:00:00Z");
const change = { repo: "o/r", fromSha: A, toSha: B };

type Routes = Record<string, unknown>;
function mockGh(routes: Routes) {
  return vi.fn(async (path: string) => {
    if (!(path in routes)) throw new Error(`想定外のパス: ${path}`);
    const v = routes[path];
    if (v instanceof Error) throw v;
    return v;
  });
}

const okRoutes = (status: unknown, date: unknown = "2026-12-01T00:00:00Z") => ({
  "repos/o/r": { default_branch: "main" },
  [`repos/o/r/compare/${B}...main`]: { status },
  [`repos/o/r/commits/${B}`]: { commit: { committer: { date } } },
});

describe("checkActionCommit", () => {
  it.each([
    ["ahead", true],
    ["identical", true],
    ["behind", false],
    ["diverged", false],
  ])(
    "compare が %s なら reachable が %s になり、日数を数える",
    async (s, ok) => {
      const gh = mockGh(okRoutes(s));
      expect(await checkActionCommit(change, gh, NOW)).toEqual({
        reachable: ok,
        ageDays: 4,
      });
    },
  );

  it("未知の compare status は error", async () => {
    const r = await checkActionCommit(change, mockGh(okRoutes("weird")), NOW);
    expect(r).toHaveProperty("error");
  });

  it("compare の status が無ければ error", async () => {
    const r = await checkActionCommit(change, mockGh(okRoutes(undefined)), NOW);
    expect(r).toHaveProperty("error");
  });

  it("日付が未来なら error", async () => {
    const r = await checkActionCommit(
      change,
      mockGh(okRoutes("ahead", "2026-12-06T00:00:00Z")),
      NOW,
    );
    expect(r).toHaveProperty("error");
  });

  it("日付が不正なら error", async () => {
    for (const d of ["yesterday", "2026-12-01", 123, null]) {
      const r = await checkActionCommit(
        change,
        mockGh(okRoutes("ahead", d)),
        NOW,
      );
      expect(r).toHaveProperty("error");
    }
  });

  it("gh が throw したら error", async () => {
    const routes = { ...okRoutes("ahead"), "repos/o/r": new Error("404") };
    const r = await checkActionCommit(change, mockGh(routes), NOW);
    expect(r).toHaveProperty("error");
  });

  it("compare で gh が throw したら error", async () => {
    const routes = {
      ...okRoutes("ahead"),
      [`repos/o/r/compare/${B}...main`]: new Error("boom"),
    };
    const r = await checkActionCommit(change, mockGh(routes), NOW);
    expect(r).toHaveProperty("error");
  });

  it("default_branch が空・不正な形なら error", async () => {
    for (const b of ["", "a b", "x?y=1", "../x", 5, undefined]) {
      const routes = {
        ...okRoutes("ahead"),
        "repos/o/r": { default_branch: b },
      };
      const gh = mockGh(routes);
      expect(await checkActionCommit(change, gh, NOW)).toHaveProperty("error");
    }
  });

  it("スラッシュ入りのブランチ名は encodeURIComponent して compare に渡す", async () => {
    const gh = mockGh({
      "repos/o/r": { default_branch: "release/1.x" },
      [`repos/o/r/compare/${B}...release%2F1.x`]: { status: "ahead" },
      [`repos/o/r/commits/${B}`]: {
        commit: { committer: { date: "2026-12-04T00:00:00Z" } },
      },
    });
    expect(await checkActionCommit(change, gh, NOW)).toEqual({
      reachable: true,
      ageDays: 1,
    });
  });

  it("repo や SHA の形が不正なら gh を呼ばずに error", async () => {
    const gh = mockGh({});
    const bad = [
      { repo: "o/r?x=1", fromSha: A, toSha: B },
      { repo: "../r", fromSha: A, toSha: B },
      { repo: "o/r", fromSha: A, toSha: "v4" },
      { repo: "o/r", fromSha: A, toSha: B.toUpperCase() },
    ];
    for (const c of bad) {
      expect(await checkActionCommit(c, gh, NOW)).toHaveProperty("error");
    }
    expect(gh).not.toHaveBeenCalled();
  });

  it("応答がオブジェクトでなければ error", async () => {
    const routes = { ...okRoutes("ahead"), "repos/o/r": "oops" };
    const r = await checkActionCommit(change, mockGh(routes), NOW);
    expect(r).toHaveProperty("error");
  });
});
