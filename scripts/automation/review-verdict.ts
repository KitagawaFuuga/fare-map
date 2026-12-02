// レビュー役の Claude の出力（--json-schema の structured_output）から、次に何をするかを決める。
// 出力が壊れていたら merge 待ちにせず人に回す。
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type Finding = {
  severity: "important" | "minor";
  file: string;
  summary: string;
};
export type Verdict = { verdict: "approve" | "changes"; findings: Finding[] };
export type NextAction = "ready" | "fix" | "needs-human";

export const VERDICT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "findings"],
  properties: {
    verdict: { type: "string", enum: ["approve", "changes"] },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "file", "summary"],
        properties: {
          severity: { type: "string", enum: ["important", "minor"] },
          file: { type: "string" },
          summary: { type: "string" },
        },
      },
    },
  },
} as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseVerdict(raw: unknown): Verdict | null {
  if (!isRecord(raw)) return null;
  const { verdict, findings } = raw;
  if (verdict !== "approve" && verdict !== "changes") return null;
  if (!Array.isArray(findings)) return null;
  const parsed: Finding[] = [];
  for (const f of findings) {
    if (!isRecord(f)) return null;
    const { severity, file, summary } = f;
    if (severity !== "important" && severity !== "minor") return null;
    if (typeof file !== "string" || typeof summary !== "string") return null;
    parsed.push({ severity, file, summary });
  }
  return { verdict, findings: parsed };
}

export function nextAction(
  raw: unknown,
  round: number,
  maxRounds: number,
): NextAction {
  const v = parseVerdict(raw);
  if (v === null) return "needs-human";
  if (!v.findings.some((f) => f.severity === "important")) return "ready";
  return round < maxRounds ? "fix" : "needs-human";
}

export function findingsMarkdown(raw: unknown): string {
  const v = parseVerdict(raw);
  if (v === null)
    return "レビューの出力を読めなかったので、人の確認に回します。";
  if (v.findings.length === 0) return "レビューの指摘はありません。";
  return [
    "| 重さ | ファイル | 内容 |",
    "|---|---|---|",
    ...v.findings.map(
      (f) =>
        // \ を先にエスケープしないと、「\|」が「\\|」になって区切りの | に戻る
        `| ${f.severity} | \`${f.file}\` | ${f.summary
          .replace(/\\/g, "\\\\")
          .replace(/\|/g, "\\|")
          .replace(/\n/g, " ")} |`,
    ),
  ].join("\n");
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined || text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function main(): void {
  if (process.argv.includes("--print-schema")) {
    process.stdout.write(`${JSON.stringify(VERDICT_JSON_SCHEMA)}\n`);
    return;
  }
  const raw = parseJson(process.env.VERDICT);
  if (process.argv.includes("--markdown")) {
    process.stdout.write(`${findingsMarkdown(raw)}\n`);
    return;
  }
  const action = nextAction(
    raw,
    Number(process.env.ROUND),
    Number(process.env.MAX_ROUNDS),
  );
  const out = process.env.GITHUB_OUTPUT;
  if (out !== undefined && out !== "")
    appendFileSync(out, `action=${action}\n`);
  process.stdout.write(`action=${action}\n`);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
