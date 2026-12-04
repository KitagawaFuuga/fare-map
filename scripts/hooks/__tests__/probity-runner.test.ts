import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chainSnapshot, checkTarget, targetPath } from "../probity-runner";

function workspace() {
  const base = realpathSync(
    mkdtempSync(path.join(tmpdir(), "probity-runner-")),
  );
  const root = path.join(base, "repo");
  mkdirSync(path.join(root, "lib"), { recursive: true });
  writeFileSync(path.join(root, "lib", "a.ts"), "export const a = 1;\n");
  const outside = path.join(base, "secret");
  writeFileSync(outside, "token");
  return { root, outside, base };
}

// Windows で権限が無いとファイルのシンボリックリンクは作れない。ディレクトリは junction で作る
function trySymlink(target: string, link: string, dir: boolean): boolean {
  try {
    symlinkSync(target, link, dir ? "junction" : "file");
    return true;
  } catch {
    return false;
  }
}

describe("checkTarget: Probity に読ませる前に、書き換えの対象がリポジトリの中の実ファイルかを見る", () => {
  it("リポジトリの中の既存のファイルと、まだ無い新しいファイルは通す", () => {
    const { root } = workspace();
    expect(checkTarget(root, path.join(root, "lib", "a.ts"))).toBeNull();
    expect(checkTarget(root, path.join(root, "lib", "new.ts"))).toBeNull();
    expect(checkTarget(root, path.join(root, "lib", "x", "y.ts"))).toBeNull();
    // 相対パスはリポジトリを基準にする
    expect(checkTarget(root, "lib/a.ts")).toBeNull();
  });

  it("リポジトリの外を指すパスは止める", () => {
    const { root, outside } = workspace();
    expect(checkTarget(root, outside)).toMatch(/リポジトリの外/);
    expect(checkTarget(root, path.join(root, "..", "secret"))).toMatch(
      /リポジトリの外/,
    );
  });

  it("途中のディレクトリがシンボリックリンクなら止める", () => {
    const { root, base } = workspace();
    mkdirSync(path.join(base, "elsewhere"));
    writeFileSync(path.join(base, "elsewhere", "t.ts"), "x");
    if (
      !trySymlink(
        path.join(base, "elsewhere"),
        path.join(root, "lib", "link"),
        true,
      )
    )
      return;
    expect(checkTarget(root, path.join(root, "lib", "link", "t.ts"))).toMatch(
      /シンボリックリンク/,
    );
  });

  it("対象のファイル自体がシンボリックリンクなら止める", () => {
    const { root, outside } = workspace();
    const link = path.join(root, "lib", "t.ts");
    if (!trySymlink(outside, link, false)) return;
    expect(checkTarget(root, link)).toMatch(/シンボリックリンク/);
  });
});

describe("targetPath: フックの入力から対象のパスを取る", () => {
  it("file_path と notebook_path を読み、どちらも無ければ null", () => {
    expect(targetPath({ tool_input: { file_path: "/r/a.ts" } })).toBe(
      "/r/a.ts",
    );
    expect(targetPath({ tool_input: { notebook_path: "/r/a.ipynb" } })).toBe(
      "/r/a.ipynb",
    );
    expect(targetPath({ tool_input: {} })).toBeNull();
    expect(targetPath("x")).toBeNull();
  });
});

describe("chainSnapshot: 確認から Probity が読むまでのあいだに、対象までの道が差し替えられていないかを見る", () => {
  it("何も変えなければ同じ、まだ無かったファイルができたら変わる", () => {
    const { root } = workspace();
    const target = path.join(root, "lib", "new.ts");
    const before = chainSnapshot(root, target);
    expect(chainSnapshot(root, target)).toBe(before);
    writeFileSync(target, "x");
    expect(chainSnapshot(root, target)).not.toBe(before);
  });

  it("ファイルを消して作り直したら変わる（別のファイルになった）", () => {
    const { root } = workspace();
    const target = path.join(root, "lib", "a.ts");
    const before = chainSnapshot(root, target);
    rmSync(target);
    writeFileSync(target, "export const a = 1;\n");
    expect(chainSnapshot(root, target)).not.toBe(before);
  });

  it("途中のディレクトリをシンボリックリンクに差し替えたら変わる", () => {
    const { root, base } = workspace();
    mkdirSync(path.join(base, "elsewhere"));
    const dir = path.join(root, "lib", "sub");
    mkdirSync(dir);
    const target = path.join(dir, "t.ts");
    const before = chainSnapshot(root, target);
    rmSync(dir, { recursive: true });
    if (!trySymlink(path.join(base, "elsewhere"), dir, true)) return;
    expect(chainSnapshot(root, target)).not.toBe(before);
  });
});
