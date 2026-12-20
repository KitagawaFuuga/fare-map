import { describe, expect, it } from "vitest";
import {
  classify,
  combine,
  isImpl,
  judge,
  outcomeOf,
  parseNameStatus,
  playwrightArgs,
  playwrightFilter,
  renderSummary,
  toBase,
  toHead,
  vitestArgs,
  type Change,
  type Classified,
  type Outcome,
  type RedOutcome,
} from "@/scripts/automation/tdd-evidence";

const A = (path: string): Change => ({ status: "A", path });
const M = (path: string): Change => ({ status: "M", path });
const D = (path: string): Change => ({ status: "D", path });

describe("parseNameStatus", () => {
  it("日本語・空白を含むパスをそのまま3件に割る", () => {
    expect(
      parseNameStatus("A\0lib/新しい 駅.ts\0M\0e2e/a.spec.ts\0D\0lib/old.ts\0"),
    ).toEqual([
      { status: "A", path: "lib/新しい 駅.ts" },
      { status: "M", path: "e2e/a.spec.ts" },
      { status: "D", path: "lib/old.ts" },
    ]);
  });

  it("空の入力は変更なし", () => {
    expect(parseNameStatus("")).toEqual([]);
  });

  it("A・M・D 以外の種類は throw する", () => {
    expect(() => parseNameStatus("T\0lib/x.ts\0")).toThrow(
      "扱えない変更の種類: T lib/x.ts",
    );
  });

  it("種類とパスの組が揃わない入力は throw する", () => {
    expect(() => parseNameStatus("A\0lib/x.ts\0M\0")).toThrow();
  });
});

describe("isImpl", () => {
  it.each([
    "lib/x.ts",
    "app/page.tsx",
    "components/a/b.tsx",
    "hooks/use-x.ts",
    "data/fares.json",
    "public/a.svg",
    "proxy.ts",
    "next.config.ts",
  ])("%s は実装", (p) => {
    expect(isImpl(p)).toBe(true);
  });

  it.each([
    "lib/__tests__/x.test.ts",
    "lib/__tests__/fixture.ts",
    "e2e/helpers.ts",
    "e2e/a.spec.ts",
    "docs/a.md",
    "scripts/x.ts",
    "README.md",
    ".github/workflows/a.yml",
  ])("%s は実装でない", (p) => {
    expect(isImpl(p)).toBe(false);
  });
});

describe("classify", () => {
  it("実装のファイルは impl に入る", () => {
    const c = classify([
      M("lib/x.ts"),
      M("data/fares.json"),
      A("public/a.svg"),
      M("proxy.ts"),
    ]);
    expect(c.impl.map((x) => x.path)).toEqual([
      "lib/x.ts",
      "data/fares.json",
      "public/a.svg",
      "proxy.ts",
    ]);
    expect(c.unit).toEqual([]);
    expect(c.e2e).toEqual([]);
  });

  it("__tests__ の *.test.ts（slow を含む）は unit、e2e の *.spec.ts は e2e に入る", () => {
    const c = classify([
      M("lib/__tests__/x.test.ts"),
      A("lib/__tests__/g.slow.test.ts"),
      A("e2e/s.spec.ts"),
    ]);
    expect(c.unit).toEqual([
      "lib/__tests__/x.test.ts",
      "lib/__tests__/g.slow.test.ts",
    ]);
    expect(c.e2e).toEqual(["e2e/s.spec.ts"]);
    expect(c.impl).toEqual([]);
  });

  it("補助ファイル・文書・scripts はどこにも入らない", () => {
    const c = classify([
      M("e2e/helpers.ts"),
      M("lib/__tests__/fixture.ts"),
      M("docs/a.md"),
      M("scripts/x.ts"),
    ]);
    expect(c).toEqual({ unit: [], e2e: [], impl: [] });
  });

  it("消したテスト（D）は unit にも e2e にも入らない", () => {
    const c = classify([
      D("lib/__tests__/gone.test.ts"),
      D("e2e/gone.spec.ts"),
    ]);
    expect(c.unit).toEqual([]);
    expect(c.e2e).toEqual([]);
  });

  it("消した実装（D）も impl に数える", () => {
    expect(classify([D("lib/old.ts")]).impl).toEqual([D("lib/old.ts")]);
  });
});

describe("toBase", () => {
  it("M・D は base から戻し、A は消す", () => {
    expect(toBase([A("lib/new.ts"), M("lib/a.ts"), D("lib/b.ts")])).toEqual({
      restore: ["lib/a.ts", "lib/b.ts"],
      remove: ["lib/new.ts"],
    });
  });
});

describe("toHead", () => {
  it("A・M は HEAD から戻し、D は消す", () => {
    expect(toHead([A("lib/new.ts"), M("lib/a.ts"), D("lib/b.ts")])).toEqual({
      restore: ["lib/new.ts", "lib/a.ts"],
      remove: ["lib/b.ts"],
    });
  });
});

describe("combine", () => {
  it("空なら pass", () => {
    expect(combine([])).toBe("pass");
  });
  it("pass と fail なら fail", () => {
    expect(combine(["pass", "fail"])).toBe("fail");
  });
  it("fail と timeout なら timeout", () => {
    expect(combine(["fail", "timeout"])).toBe("timeout");
  });
  it("timeout と error なら error", () => {
    expect(combine(["timeout", "error"])).toBe("error");
  });
  it("順序によらず強いほうが残る", () => {
    expect(combine(["error", "pass", "timeout"])).toBe("error");
  });
});

describe("outcomeOf", () => {
  it("終了コード 0 は pass", () => {
    expect(outcomeOf({ status: 0 })).toBe("pass");
  });
  it("0 以外は fail", () => {
    expect(outcomeOf({ status: 1 })).toBe("fail");
  });
  it("ETIMEDOUT は timeout", () => {
    expect(outcomeOf({ status: null, error: { code: "ETIMEDOUT" } })).toBe(
      "timeout",
    );
  });
  it("起動できない（ENOENT）は error", () => {
    expect(outcomeOf({ status: null, error: { code: "ENOENT" } })).toBe(
      "error",
    );
  });
  it("status が null で error も無い（シグナルで死んだ）は error", () => {
    expect(outcomeOf({ status: null })).toBe("error");
  });
  it("status が 0 でも error があれば error", () => {
    expect(outcomeOf({ status: 0, error: { code: "EPERM" } })).toBe("error");
  });
});

const testsChanged: Classified = {
  unit: ["lib/__tests__/x.test.ts"],
  e2e: [],
  impl: [M("lib/x.ts")],
};

describe("judge", () => {
  const rows: {
    name: string;
    c: Classified;
    green: Outcome | null;
    red: RedOutcome | null;
    ok: boolean;
    reason: string;
  }[] = [
    {
      name: "impl が空",
      c: { unit: [], e2e: [], impl: [] },
      green: null,
      red: null,
      ok: true,
      reason:
        "アプリの挙動を変えるファイルの変更が無いので、確かめることは無い",
    },
    {
      name: "unit と e2e が両方空",
      c: { unit: [], e2e: [], impl: [M("lib/x.ts")] },
      green: null,
      red: null,
      ok: false,
      reason:
        "実装を変えているのに、テスト（__tests__/ の *.test.ts、e2e/ の *.spec.ts）が変わっていない",
    },
    {
      name: "green が error",
      c: testsChanged,
      green: "error",
      red: null,
      ok: false,
      reason: "直した後のコードで、テストを起動できない",
    },
    {
      name: "green が timeout",
      c: testsChanged,
      green: "timeout",
      red: null,
      ok: false,
      reason: "直した後のコードで、テストが時間内に終わらない",
    },
    {
      name: "green が fail",
      c: testsChanged,
      green: "fail",
      red: null,
      ok: false,
      reason: "直した後のコードで、変えたテストが通らない",
    },
    {
      name: "red が build-failed",
      c: testsChanged,
      green: "pass",
      red: "build-failed",
      ok: false,
      reason: "直す前のコードがビルドできない",
    },
    {
      name: "red が error",
      c: testsChanged,
      green: "pass",
      red: "error",
      ok: false,
      reason: "直す前のコードで、テストを起動できない",
    },
    {
      name: "red が timeout",
      c: testsChanged,
      green: "pass",
      red: "timeout",
      ok: false,
      reason: "直す前のコードで、テストが時間内に終わらない",
    },
    {
      name: "red が pass",
      c: testsChanged,
      green: "pass",
      red: "pass",
      ok: false,
      reason: "変えたテストが、直す前のコードでも通る（変更を捕まえていない）",
    },
    {
      name: "red が fail",
      c: testsChanged,
      green: "pass",
      red: "fail",
      ok: true,
      reason: "変えたテストが、直す前のコードで落ち、直した後のコードで通る",
    },
  ];

  it.each(rows)("$name", ({ c, green, red, ok, reason }) => {
    expect(judge(c, green, red)).toEqual({ ok, reason });
  });

  it("補助ファイルと実装だけの変更は「テストが変わっていない」", () => {
    const c = classify([M("e2e/helpers.ts"), M("lib/x.ts")]);
    expect(judge(c, null, null)).toEqual({
      ok: false,
      reason:
        "実装を変えているのに、テスト（__tests__/ の *.test.ts、e2e/ の *.spec.ts）が変わっていない",
    });
  });

  it("green が pass でも red を流していなければ通さない", () => {
    expect(judge(testsChanged, "pass", null).ok).toBe(false);
  });
});

describe("playwrightFilter", () => {
  // Playwright は位置引数の正規表現を絶対パスに当てる（"gi" で作る）
  const root = process.cwd().split("\\").join("/");
  const re = (file: string) => new RegExp(playwrightFilter(file, root), "gi");

  it("リポジトリ内の絶対パスに当たる", () => {
    expect(re("e2e/a.spec.ts").test(`${root}/e2e/a.spec.ts`)).toBe(true);
  });

  it("別のディレクトリの同名ファイルや、後ろに文字が続くパスには当たらない", () => {
    expect(re("e2e/a.spec.ts").test(`${root}/x/e2e/a.spec.ts`)).toBe(false);
    expect(re("e2e/a.spec.ts").test(`${root}/e2e/a.spec.tsx`)).toBe(false);
    expect(re("e2e/a.spec.ts").test(`${root}/e2e/aXspec.ts`)).toBe(false);
  });

  it("正規表現の記号を含むパスも、そのパスだけに当たる", () => {
    expect(re("e2e/a(b)+.spec.ts").test(`${root}/e2e/a(b)+.spec.ts`)).toBe(
      true,
    );
    expect(re("e2e/a(b)+.spec.ts").test(`${root}/e2e/abb.spec.ts`)).toBe(false);
  });
});

describe("vitestArgs", () => {
  it("緑は run とファイルだけで、テストが見つからなければ落ちる", () => {
    expect(vitestArgs(["lib/__tests__/a.test.ts"], "green")).toEqual([
      "run",
      "lib/__tests__/a.test.ts",
    ]);
  });

  it("赤は --passWithNoTests を付け、見つからなかったことを赤に数えない", () => {
    expect(vitestArgs(["lib/__tests__/a.test.ts"], "red")).toEqual([
      "run",
      "lib/__tests__/a.test.ts",
      "--passWithNoTests",
    ]);
  });
});

describe("playwrightArgs", () => {
  const root = process.cwd().split("\\").join("/");
  const projects = ["--project", "chromium", "--project", "mobile-chrome"];

  it("緑は test・絶対パスの正規表現・project だけで、テストが見つからなければ落ちる", () => {
    expect(playwrightArgs(["e2e/a.spec.ts"], root, "green")).toEqual([
      "test",
      playwrightFilter("e2e/a.spec.ts", root),
      ...projects,
    ]);
  });

  it("赤は --pass-with-no-tests を付け、見つからなかったことを赤に数えない", () => {
    expect(playwrightArgs(["e2e/a.spec.ts"], root, "red")).toEqual([
      "test",
      playwrightFilter("e2e/a.spec.ts", root),
      ...projects,
      "--pass-with-no-tests",
    ]);
  });
});

describe("renderSummary", () => {
  const c: Classified = {
    unit: ["lib/__tests__/x.test.ts"],
    e2e: ["e2e/a|b.spec.ts", "e2e/<c>`d`.spec.ts"],
    impl: [M("lib/x.ts")],
  };
  const v = judge(c, "pass", "fail");
  const md = renderSummary(c, "pass", "fail", v);

  it("見出し・流したテスト・reason を含む", () => {
    expect(md).toContain("### 赤→緑の確認");
    expect(md).toContain("| テスト | 種類 |");
    expect(md).toContain("lib/__tests__/x.test.ts");
    expect(md).toContain(v.reason);
  });

  it("種類を単体と画面で書き分ける", () => {
    expect(md).toMatch(/lib\/__tests__\/x\.test\.ts \| 単体 \|/);
    expect(md).toMatch(/e2e\/a\\\|b\.spec\.ts \| 画面 \|/);
  });

  it("パスの | ` < > をエスケープする", () => {
    expect(md).toContain("e2e/a\\|b.spec.ts");
    expect(md).toContain("e2e/&lt;c&gt;\\`d\\`.spec.ts");
    expect(md).not.toContain("e2e/a|b.spec.ts");
  });

  describe("セルのエスケープ", () => {
    const cell = (p: string) =>
      renderSummary(
        { unit: [p], e2e: [], impl: [] },
        "pass",
        "fail",
        judge({ unit: [p], e2e: [], impl: [] }, "pass", "fail"),
      );

    it("バックスラッシュを先に逃がし、続く | も逃がす", () => {
      expect(cell("e2e/a\\|b.spec.ts")).toContain(
        "| e2e/a\\\\\\|b.spec.ts | 単体 |",
      );
    });

    it("& と > を実体参照にする", () => {
      expect(cell("a&b>c.test.ts")).toContain(
        "| a&amp;b&gt;c.test.ts | 単体 |",
      );
    });

    it("パスの改行は空白にして表の行を壊さない", () => {
      const out = cell("a\nb\r\nc.test.ts");
      expect(out).toContain("| a b  c.test.ts | 単体 |");
    });
  });

  it("赤と緑の結果の行を出す", () => {
    expect(md).toContain("赤（直す前）: 落ちた");
    expect(md).toContain("緑（直した後）: 通った");
  });

  it("流していないときはそう書く", () => {
    const none = renderSummary(
      { unit: [], e2e: [], impl: [] },
      null,
      null,
      judge({ unit: [], e2e: [], impl: [] }, null, null),
    );
    expect(none).toContain("赤（直す前）: 流していない");
    expect(none).toContain("緑（直した後）: 流していない");
  });
});
