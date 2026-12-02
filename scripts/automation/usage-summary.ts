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

const FILE_READ_TOOLS = new Set(["Read", "Grep", "Glob"]);

// ファイルを読む道具が拒否されたら、AI は中身を見ないまま「問題なし」と返しうる。
// 結果を使う前に数えて、0 でなければ止める（2026-12-02、設定の誤りでリポジトリを1つも読めないまま0件で成功した）
export function denials(
  messages: unknown,
): { all: number; fileRead: number } | null {
  const result = Array.isArray(messages)
    ? [...messages].reverse().find((m) => isRecord(m) && m.type === "result")
    : undefined;
  // 項目が無いのは「拒否0」ではなく「分からない」。SDK で名前が変わったときに黙って通さない
  if (!isRecord(result) || !Array.isArray(result.permission_denials))
    return null;
  const list: unknown[] = result.permission_denials;
  return {
    all: list.length,
    fileRead: list.filter(
      (d) =>
        isRecord(d) &&
        typeof d.tool_name === "string" &&
        FILE_READ_TOOLS.has(d.tool_name),
    ).length,
  };
}

function readMessages(path: string): unknown {
  if (path === "" || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function main(): void {
  // 引数: --header か、--final-text <execution_file> か、--file-read-denials <execution_file>（数か unknown）か、<手順の名前> <execution_file のパス（空でもよい）>
  if (process.argv[2] === "--header") {
    process.stdout.write(`${HEADER}\n`);
    return;
  }
  if (process.argv[2] === "--final-text") {
    process.stdout.write(finalText(readMessages(process.argv[3] ?? ""), 3000));
    return;
  }
  if (process.argv[2] === "--file-read-denials") {
    const d = denials(readMessages(process.argv[3] ?? ""));
    process.stdout.write(`${d === null ? "unknown" : String(d.fileRead)}\n`);
    return;
  }
  const [label = "?", path = ""] = process.argv.slice(2);
  const messages = readMessages(path);
  const d = denials(messages);
  process.stdout.write(`${usageRow(label, messages)}\n`);
  if (d !== null && d.all > 0)
    process.stdout.write(
      `\n拒否された道具の呼び出し: ${String(d.all)} 回（うちファイルの読み取り ${String(d.fileRead)} 回）\n\n${deniedTargets(messages)}\n`,
    );
}

function lastResult(messages: unknown): unknown {
  return Array.isArray(messages)
    ? [...messages].reverse().find((m) => isRecord(m) && m.type === "result")
    : undefined;
}

// commit が無かったときに、理由を Issue に残すための AI の最後の報告。公開の前に sanitize と secret-scan を通す
export function finalText(messages: unknown, max: number): string {
  const result = lastResult(messages);
  return isRecord(result) && typeof result.result === "string"
    ? result.result.slice(0, max)
    : "";
}

// 原因を追えるよう、拒否された道具と対象（パス・URL・Bash のコマンド）だけを出す。ファイルの本文は出さない
export function deniedTargets(messages: unknown): string {
  const result = lastResult(messages);
  const list: unknown[] =
    isRecord(result) && Array.isArray(result.permission_denials)
      ? result.permission_denials
      : [];
  const clean = (v: unknown) =>
    typeof v === "string" ? v.replace(/[`\r\n]/g, " ").slice(0, 200) : "?";
  return list
    .slice(0, 20)
    .map((d) => {
      if (!isRecord(d)) return "- ?";
      const input = isRecord(d.tool_input) ? d.tool_input : {};
      const target = [
        input.file_path,
        input.path,
        input.url,
        input.pattern,
        input.command,
      ].find((v) => typeof v === "string");
      return `- ${clean(d.tool_name)} \`${clean(target)}\``;
    })
    .join("\n");
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
