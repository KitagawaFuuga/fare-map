import { describe, expect, it } from "vitest";
import { findSecrets } from "@/scripts/automation/secret-scan";

// 本物に見える文字列をファイルに置くと秘密情報の検査（コミットのフック）に止められるので、組み立てて作る
const fake = (...parts: string[]) => parts.join("");
const body = "AbCdEf0123456789xyzABCDEFGHIJ";

describe("findSecrets", () => {
  it("Claude・GitHub のトークンと秘密鍵を見つけ、値ではなく種類だけを返す", () => {
    const found = findSecrets(
      [
        `token ${fake("sk-", "ant-", "oat01-", body)}`,
        fake("gh", "s_", body),
        fake("github", "_pat_", "11", body),
        fake("-----BEGIN ", "RSA PRIVATE ", "KEY-----"),
        `https://${fake("x-access", "-token:")}abc@github.com/o/r.git`,
      ].join("\n"),
    );
    expect(found).toEqual([
      "Claude のトークン",
      "GitHub のトークン",
      "GitHub のトークン",
      "秘密鍵",
      "URL に埋め込んだトークン",
    ]);
    expect(found.join()).not.toContain("AbCdEf");
  });

  it("普通の文・短い似た文字列は見つけない", () => {
    expect(
      findSecrets("sk-ant と書いた説明。ghs_ は接頭辞。BEGIN 節。"),
    ).toEqual([]);
  });
});
