// Probity（TDD の強制のフック）の --debug ログ（JSON Lines）から、呼ばれた回数・止めた回数と、
// 止めたファイルと理由を要約欄に出す。CI の Claude でフックが動いているかを確かめるため。
// 使い方: node probity-summary.ts <log>（ログが無ければ「呼ばれなかった」と出す）
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

const clean = (v: unknown) =>
  typeof v === "string" ? v.replace(/[`\r\n]/g, " ").slice(0, 200) : "?";

export function probitySummary(log: string | undefined): string {
  if (log === undefined) return "Probity: 呼ばれなかった（ログが無い）";
  const entries = log
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map(parseLine)
    .filter(isRecord);
  const blocks = entries.flatMap((e) => {
    const out = isRecord(e.response) ? e.response.hookSpecificOutput : null;
    if (!isRecord(out) || out.permissionDecision !== "deny") return [];
    const input =
      isRecord(e.request) && isRecord(e.request.tool_input)
        ? e.request.tool_input
        : {};
    return [
      `- \`${clean(input.file_path)}\`: ${clean(out.permissionDecisionReason)}`,
    ];
  });
  const head = `Probity: 呼ばれた ${String(entries.length)} 回・止めた ${String(blocks.length)} 回`;
  return blocks.length === 0
    ? head
    : [head, "", ...blocks.slice(0, 10)].join("\n");
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const path = process.argv[2] ?? "";
  process.stdout.write(
    probitySummary(existsSync(path) ? readFileSync(path, "utf8") : undefined) +
      "\n",
  );
}
