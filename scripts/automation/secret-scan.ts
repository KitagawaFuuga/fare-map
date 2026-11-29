// AI が書いた文章（PR の本文・commit・差分・所見・レビューの指摘）を公開する前に、トークンや秘密鍵が混ざっていないかを見る。
// 注入された指示で Claude が自分の環境のトークンを書き出しても、公開される前に止めるため。値は出さず、種類だけを返す。
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const PATTERNS: readonly [string, RegExp][] = [
  ["Claude のトークン", /sk-ant-[A-Za-z0-9_-]{10,}/g],
  ["GitHub のトークン", /\bgh[pousr]_[A-Za-z0-9]{20,}/g],
  ["GitHub のトークン", /\bgithub_pat_[A-Za-z0-9_]{20,}/g],
  ["秘密鍵", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["URL に埋め込んだトークン", /x-access-token:[^@\s]+@/g],
];

export function findSecrets(text: string): string[] {
  const found: { at: number; kind: string }[] = [];
  for (const [kind, re] of PATTERNS) {
    for (const m of text.matchAll(re)) found.push({ at: m.index, kind });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.kind);
}

function main(): void {
  const kinds = findSecrets(readFileSync(0, "utf8"));
  if (kinds.length > 0) {
    process.stdout.write(
      `秘密情報らしいものが含まれている: ${[...new Set(kinds)].join("、")}\n`,
    );
    process.exitCode = 1;
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
