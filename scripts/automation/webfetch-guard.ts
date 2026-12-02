// 巡回の Claude の WebFetch を、公式ドキュメントのホストだけに限る PreToolUse フック。
// 許可ルールの WebFetch(domain:…) だけでは、Claude Code が組み込みで許す文書ドメインを止められないので、ここで強制する。
// 信用できない Web の内容と外への通信を同じ AI にそろえない（lethal trifecta）ため。
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const ALLOWED_HOSTS: readonly string[] = [
  "developer.apple.com",
  "www.w3.org",
  "web.dev",
  "developer.mozilla.org",
  "nextjs.org",
  "react.dev",
  "m3.material.io",
  "docs.npmjs.com",
  "docs.github.com",
  "github.blog",
  "code.claude.com",
  "playwright.dev",
  "vitest.dev",
  "maplibre.org",
];

export function isAllowedUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (
    u.protocol !== "https:" ||
    u.username !== "" ||
    u.password !== "" ||
    u.port !== ""
  )
    return false;
  return ALLOWED_HOSTS.includes(u.hostname);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function decide(input: unknown): { block: boolean; reason: string } {
  if (!isRecord(input))
    return { block: true, reason: "フックの入力を読めない" };
  if (input.tool_name !== "WebFetch") return { block: false, reason: "" };
  const url = isRecord(input.tool_input) ? input.tool_input.url : undefined;
  if (typeof url !== "string")
    return { block: true, reason: "WebFetch の URL が無い" };
  if (isAllowedUrl(url)) return { block: false, reason: "" };
  return {
    block: true,
    reason: `許可していないホスト: ${url}（許可: ${ALLOWED_HOSTS.join(", ")}）`,
  };
}

function main(): void {
  let input: unknown = null;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    input = null;
  }
  const { block, reason } = decide(input);
  if (block) {
    // exit 2 で Claude Code がツールの呼び出しを止め、stderr を Claude に返す
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
