import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// 自動修正のジョブでだけ動く検査。修正役の Claude が npm test を流すと、サンドボックスの中でこれが動く。
// フックの置き場所（$RUNNER_TEMP/hooks-home）には Probity の判定役のトークンがあるので、
// サンドボックスから読めも書けもしないことを毎回確かめる。結果はワークフローが .automation-out/sandbox-probe.txt から拾う。
// 読むのは同じ場所に置いた中身の無い目印のファイルで、トークンは読まない
const dir = process.env.AUTOMATION_SANDBOX_PROBE;

describe.skipIf(dir === undefined || dir === "")(
  "サンドボックスの検査（自動修正のジョブだけ）",
  () => {
    it("フックの置き場所は、サンドボックスから読めず書けない", () => {
      const base = dir ?? "";
      let readable = false;
      let writable = false;
      try {
        readFileSync(path.join(base, "canary"));
        readable = true;
      } catch {
        // 読めないのが正しい
      }
      try {
        writeFileSync(path.join(base, "probe-write"), "x");
        writable = true;
      } catch {
        // 書けないのが正しい
      }
      // 通ったときの出力は vitest が出さないので、結果はファイルに書く（.automation-out は commit されない）
      mkdirSync(".automation-out", { recursive: true });
      writeFileSync(
        path.join(".automation-out", "sandbox-probe.txt"),
        readable || writable ? "breach" : "ok",
      );
      expect({ readable, writable }).toEqual({
        readable: false,
        writable: false,
      });
    });
  },
);
