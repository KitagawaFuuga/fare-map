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

// 止めた理由の出どころ。engine は止めた規則の trace を最後に積む。
// 規則に入る前の失敗（設定を読めない等）は trace が空のまま、理由に接頭辞なしで止める
// 判定役（AI）の呼び出しや出力の読み取りの失敗は、Probity の中で violation に変わり trace 上は判定に見える。
// その理由の書き出しは決まっているので、先頭で見分ける（dist/vendors/to-verdict.js・claude-code/agent.js・Agent SDK のプロセスの終了）。
// SDK がほかの文言で投げた失敗は「判定」に見えるので、確かめるときは理由も読む
const VALIDATOR_FAILURE =
  /^(Probity: )?(could not parse verdict from validator output|validator returned unexpected shape|no result message received|expected string result from validator|enforceTdd: no AI agent available|Claude Code process exited|Claude Code executable not found)/;

function blockKind(trace: unknown, reason: unknown): string {
  const last = Array.isArray(trace) ? (trace.at(-1) as unknown) : undefined;
  if (isRecord(last) && last.kind === "rule-evaluated")
    return typeof reason === "string" && VALIDATOR_FAILURE.test(reason)
      ? "判定役の失敗"
      : "判定";
  if (isRecord(last) && last.kind === "rule-failed") return "規則の失敗";
  return "Probity の失敗";
}

export function probitySummary(log: string | undefined): string {
  // ログはフックが終わってから書かれる。フックが呼ばれない・AUTOMATION_HOOKS_HOME が届かない・時間切れのどれでも無くなる
  if (log === undefined)
    return "Probity: ログが無い（呼ばれなかった、または AUTOMATION_HOOKS_HOME が届いていない）";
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
      `- \`${clean(input.file_path ?? input.notebook_path)}\`（${blockKind(e.trace, out.permissionDecisionReason)}）: ${clean(out.permissionDecisionReason)}`,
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
