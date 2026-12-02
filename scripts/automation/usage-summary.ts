// claude-code-action の execution_file（SDK のメッセージの配列）から、使った量を要約欄の表の1行にする。
// Pro の枠は手作業と同じなので、実行ごとに量を見て回数を決める。数だけを出し、本文は出さない。
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const HEADER =
  "| 手順 | 結果 | ターン | 入力 | 出力 | キャッシュ読み | キャッシュ作成 | 秒 |\n|---|---|---|---|---|---|---|---|";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const fmt = (v: unknown) =>
  typeof v === "number" ? v.toLocaleString("en-US") : "-";

export function usageRow(label: string, messages: unknown): string {
  const result = Array.isArray(messages)
    ? [...messages].reverse().find((m) => isRecord(m) && m.type === "result")
    : undefined;
  if (!isRecord(result))
    return `| ${label} | 記録なし | - | - | - | - | - | - |`;
  const usage = isRecord(result.usage) ? result.usage : {};
  const seconds =
    typeof result.duration_ms === "number"
      ? Math.round(result.duration_ms / 1000)
      : undefined;
  return `| ${label} | ${typeof result.subtype === "string" ? result.subtype : "-"} | ${fmt(result.num_turns)} | ${fmt(
    usage.input_tokens,
  )} | ${fmt(usage.output_tokens)} | ${fmt(usage.cache_read_input_tokens)} | ${fmt(
    usage.cache_creation_input_tokens,
  )} | ${fmt(seconds)} |`;
}

function main(): void {
  // 引数: --header か、<手順の名前> <execution_file のパス（空でもよい）>
  if (process.argv[2] === "--header") {
    process.stdout.write(`${HEADER}\n`);
    return;
  }
  const [label = "?", path = ""] = process.argv.slice(2);
  let messages: unknown = null;
  if (path !== "" && existsSync(path)) {
    try {
      messages = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      messages = null;
    }
  }
  process.stdout.write(`${usageRow(label, messages)}\n`);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
