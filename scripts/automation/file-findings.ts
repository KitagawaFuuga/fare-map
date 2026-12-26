// 巡回の Claude が返した所見（--json-schema の structured_output）を、決まった手順で Issue にする。
// 起票の件数・ラベル・本文の見出しはここで強制する。出典の無い所見は起票しない（設計書: 根拠と出典を書けるものだけ）。
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { touchesProtected } from "./check-diff.ts";

export type FindingType =
  | "performance"
  | "design"
  | "dependencies"
  | "bug"
  | "improvement"
  | "docs"
  | "tests";
export type Priority = "high" | "medium" | "low";
export type Finding = {
  title: string;
  type: FindingType;
  priority: Priority;
  problem: string;
  where: string;
  files: string[];
  evidence: string;
  sources: string[];
  impact: string;
  priorityReason: string;
};

const TYPES: readonly FindingType[] = [
  "performance",
  "design",
  "dependencies",
  "bug",
  "improvement",
  "docs",
  "tests",
];
const PRIORITIES: readonly Priority[] = ["high", "medium", "low"];
const TEXT_FIELDS = [
  "title",
  "problem",
  "where",
  "evidence",
  "impact",
  "priorityReason",
] as const;

const text = { type: "string" } as const;
export const FINDINGS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findings"],
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [...TEXT_FIELDS, "type", "priority", "sources", "files"],
        properties: {
          title: text,
          type: { type: "string", enum: TYPES },
          priority: { type: "string", enum: PRIORITIES },
          problem: text,
          where: text,
          files: { type: "array", items: text },
          evidence: text,
          sources: { type: "array", minItems: 1, items: text },
          impact: text,
          priorityReason: text,
        },
      },
    },
  },
} as const;

// 既存のラベル（bug・dependencies・documentation）は重ねて作らない
export function labelsFor(type: FindingType, priority: Priority): string[] {
  const typeLabel =
    type === "dependencies" || type === "bug"
      ? type
      : type === "docs"
        ? "documentation"
        : `type:${type}`;
  return ["source:ai", typeLabel, `priority:${priority}`];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isHttpsUrl(s: string): boolean {
  try {
    return new URL(s).protocol === "https:";
  } catch {
    return false;
  }
}

function parseFinding(v: unknown): Finding | null {
  if (!isRecord(v)) return null;
  const { type, priority, sources } = v;
  if (typeof type !== "string" || !(TYPES as readonly string[]).includes(type))
    return null;
  if (
    typeof priority !== "string" ||
    !(PRIORITIES as readonly string[]).includes(priority)
  )
    return null;
  if (!Array.isArray(sources) || sources.length === 0) return null;
  if (
    !sources.every((s): s is string => typeof s === "string" && isHttpsUrl(s))
  )
    return null;
  const fields: Partial<Record<(typeof TEXT_FIELDS)[number], string>> = {};
  for (const f of TEXT_FIELDS) {
    const value = v[f];
    if (typeof value !== "string" || value.trim() === "") return null;
    fields[f] = value;
  }
  // 変えるファイルは任意。形が違えば無いものとして扱う（直す側の check-diff が最後に止める）
  const files =
    Array.isArray(v.files) &&
    v.files.every((f): f is string => typeof f === "string")
      ? v.files.map((f) =>
          f
            .trim()
            .replace(/^`|`$/g, "")
            .replace(/\\/g, "/")
            .replace(/^(\.\/|\/)+/, ""),
        )
      : [];
  return {
    title: fields.title ?? "",
    type: type as FindingType,
    priority: priority as Priority,
    problem: fields.problem ?? "",
    where: fields.where ?? "",
    files,
    evidence: fields.evidence ?? "",
    sources,
    impact: fields.impact ?? "",
    priorityReason: fields.priorityReason ?? "",
  };
}

function body(f: Finding): string {
  return [
    "## 何が問題か",
    f.problem,
    "",
    "## どこで見つけたか",
    f.where,
    "",
    ...(f.files.length > 0
      ? ["## 変えるファイル", ...f.files.map((p) => `- \`${p}\``), ""]
      : []),
    "## 根拠",
    f.evidence,
    "",
    "## 影響",
    f.impact,
    "",
    "## 優先度とその理由",
    `${f.priority}: ${f.priorityReason}`,
    "",
    "## 出典",
    ...f.sources.map((s) => `- ${s}`),
    "",
    "---",
    "週1回の巡回（auto-patrol）が起票しました。",
  ].join("\n");
}

export function toIssues(
  raw: unknown,
  max: number,
): { title: string; body: string; labels: string[] }[] {
  if (!isRecord(raw) || !Array.isArray(raw.findings)) return [];
  return raw.findings
    .map(parseFinding)
    .filter((f): f is Finding => f !== null)
    .sort(
      (a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority),
    )
    .slice(0, max)
    .map((f) => ({
      title: f.title,
      body: body(f),
      // 仕組みのファイルは AI の修正では push できないので、夜の自動修正に選ばせず最初から人に回す
      labels: [
        ...labelsFor(f.type, f.priority),
        ...(touchesProtected(f.files).length > 0 ? ["needs-human"] : []),
      ],
    }));
}

function main(): void {
  if (process.argv.includes("--print-schema")) {
    process.stdout.write(`${JSON.stringify(FINDINGS_JSON_SCHEMA)}\n`);
    return;
  }
  let raw: unknown = null;
  try {
    raw = JSON.parse(process.env.FINDINGS ?? "");
  } catch {
    raw = null;
  }
  const max = Number(process.env.MAX ?? "3");
  const issues = toIssues(raw, Number.isInteger(max) && max > 0 ? max : 3);
  for (const issue of issues) {
    // 本文は標準入力で渡す（引数に入れるとシェルの解釈を受ける）。GH_TOKEN は App のトークン
    execFileSync(
      "gh",
      [
        "issue",
        "create",
        "--title",
        issue.title,
        "--body-file",
        "-",
        ...issue.labels.flatMap((l) => ["--label", l]),
      ],
      { input: issue.body, stdio: ["pipe", "inherit", "inherit"] },
    );
  }
  process.stdout.write(`${String(issues.length)} 件を起票した\n`);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
