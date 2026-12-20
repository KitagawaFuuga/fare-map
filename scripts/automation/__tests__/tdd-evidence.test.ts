import { describe, expect, it } from "vitest";
import {
  playwrightArgs,
  playwrightFilter,
  vitestArgs,
} from "@/scripts/automation/tdd-evidence";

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
