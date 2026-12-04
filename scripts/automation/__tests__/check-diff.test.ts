import { describe, expect, it } from "vitest";
import {
  MAX_DIFF_LINES,
  checkDiff,
  countedLines,
  touchesProtected,
  touchesTddDirs,
  touchesUi,
} from "@/scripts/automation/check-diff";

describe("touchesProtected", () => {
  it("review.md・scripts/automation・.github・package.json に触れる差分は止め、lib/ や components/ は通す", () => {
    expect(
      touchesProtected([
        ".claude/automation/review.md",
        "lib/fare/calculator.ts",
      ]),
    ).toEqual([".claude/automation/review.md"]);
    expect(
      touchesProtected([
        "scripts/automation/check-diff.ts",
        ".github/workflows/ci.yml",
        "package.json",
      ]),
    ).toHaveLength(3);
    expect(
      touchesProtected([
        "lib/fare/calculator.ts",
        "components/SearchPanel.tsx",
      ]),
    ).toEqual([]);
  });

  it("eslint.config・tsconfig・.npmrc・AGENTS.md・CLAUDE.md・.automation-out も仕組みのファイルとして止める", () => {
    const paths = [
      "eslint.config.mjs",
      "tsconfig.json",
      ".npmrc",
      "AGENTS.md",
      "CLAUDE.md",
      ".automation-out/pr-body.md",
      "playwright.config.ts",
      "vitest.stryker.config.ts",
      "next.config.ts",
      "Dockerfile",
      // 自動修正のジョブのワークツリーにだけ現れる MCP の設定。混ざると次の実行に効く
      ".mcp.json",
    ];
    expect(touchesProtected(paths)).toEqual(paths);
  });

  it("名前が似ているだけのファイルは止めない", () => {
    expect(
      touchesProtected([
        "lib/package.ts",
        "docs/CLAUDE-notes.md",
        "app/agents/page.tsx",
      ]),
    ).toEqual([]);
  });
});

describe("countedLines", () => {
  it("テストのファイルと2進を除いて追加＋削除を数える", () => {
    expect(
      countedLines(
        "200\t100\tlib/a.ts\n500\t0\tlib/__tests__/a.test.ts\n30\t0\te2e/x.spec.ts\n-\t-\tpublic/x.png\n",
      ),
    ).toBe(300);
  });
});

describe("checkDiff", () => {
  it("300行ちょうどは通し、301行で止める", () => {
    expect(MAX_DIFF_LINES).toBe(300);
    expect(checkDiff("300\t0\tlib/a.ts", { tddGuard: false }).ok).toBe(true);
    expect(checkDiff("301\t0\tlib/a.ts", { tddGuard: false }).ok).toBe(false);
  });

  it("仕組みのファイルに触れたら理由付きで止める", () => {
    const r = checkDiff("1\t0\t.claude/settings.json", { tddGuard: false });
    expect(r.ok).toBe(false);
    expect(r.reasons.join()).toContain(".claude/settings.json");
  });

  it("2進のファイル（行数で測れない）を変える差分は、テストの場所でも理由付きで止める", () => {
    const r = checkDiff("-\t-\tpublic/x.png\n", { tddGuard: false });
    expect(r.ok).toBe(false);
    expect(r.reasons.join()).toContain("public/x.png");
    expect(
      checkDiff("-\t-\tlib/__tests__/fixtures/a.zip\n", { tddGuard: false }).ok,
    ).toBe(false);
    // 2進でない行は止めない（行数 0 の変更も通す）
    expect(checkDiff("0\t0\tdocs/a.md\n", { tddGuard: false }).ok).toBe(true);
  });

  it("tddGuard のときだけ lib/ などに触れた差分を止める", () => {
    expect(checkDiff("1\t0\tlib/a.ts", { tddGuard: true }).ok).toBe(false);
    expect(checkDiff("1\t0\tlib/a.ts", { tddGuard: false }).ok).toBe(true);
    expect(checkDiff("1\t0\tdocs/a.md", { tddGuard: true }).ok).toBe(true);
  });
});

describe("touchesUi / touchesTddDirs", () => {
  it("画面に関わるパスだけ ui と判定する", () => {
    expect(touchesUi(["components/SearchPanel.tsx"])).toBe(true);
    expect(touchesUi(["app/globals.css"])).toBe(true);
    expect(touchesUi(["lib/fare/calculator.ts"])).toBe(false);
  });

  it("TDD の対象のディレクトリを見分ける", () => {
    expect(touchesTddDirs(["hooks/useX.ts"])).toBe(true);
    expect(touchesTddDirs(["scripts/fare/a.ts", "docs/a.md"])).toBe(false);
  });
});

describe("ファイル名の書き方ですり抜けない", () => {
  it("-z（NUL 区切り）の numstat を読み、非 ASCII の名前でも仕組みのファイルを止める", () => {
    const z = "1\t0\t.claude/automation/日本語.md\u00002\t0\tlib/a.ts\u0000";
    const r = checkDiff(z, { tddGuard: false });
    expect(r.ok).toBe(false);
    expect(r.reasons.join()).toContain(".claude/automation/日本語.md");
    expect(countedLines(z)).toBe(3);
  });

  it("引用符で囲まれたパス（-z なしの非 ASCII）は中身を確かめられないので止める", () => {
    // git は非 ASCII の名前を "scripts/automation/\346\227\245.ts" のように8進で引用する
    const r = checkDiff('1\t0\t"scripts/automation/\\346\\227\\245.ts"\n', {
      tddGuard: false,
    });
    expect(r.ok).toBe(false);
  });
});
