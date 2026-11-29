// AI（App のボット）が出した PR が、種類ごとにどれだけ merge されたかを数える。dora.yml が月1回、要約欄に出す。
// merge される割合が低い観点は役に立っていない。巡回から外すかは人が決める（docs/automation.md）。
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type AiPr = {
  number: number;
  author: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  labels: string[];
  createdAt: string;
};
export type TypeStats = {
  type: string;
  opened: number;
  merged: number;
  closedUnmerged: number;
  needsHuman: number;
  mergeRate: number | null;
};

const EXISTING_TYPES = ["bug", "dependencies", "documentation"];

function typeOf(labels: string[]): string {
  return (
    labels.find((l) => l.startsWith("type:") || EXISTING_TYPES.includes(l)) ??
    "なし"
  );
}

export function aiPrStats(
  prs: AiPr[],
  appSlug: string,
  since: Date,
): TypeStats[] {
  const isApp = (a: string) =>
    a === `app/${appSlug}` || a === `${appSlug}[bot]` || a === appSlug;
  const rows = new Map<string, TypeStats>();
  for (const p of prs) {
    if (!isApp(p.author) || Date.parse(p.createdAt) < since.getTime()) continue;
    const type = typeOf(p.labels);
    const row = rows.get(type) ?? {
      type,
      opened: 0,
      merged: 0,
      closedUnmerged: 0,
      needsHuman: 0,
      mergeRate: null,
    };
    row.opened += 1;
    if (p.state === "MERGED") row.merged += 1;
    if (p.state === "CLOSED") row.closedUnmerged += 1;
    if (p.labels.includes("needs-human")) row.needsHuman += 1;
    rows.set(type, row);
  }
  return [...rows.values()].map((r) => {
    const decided = r.merged + r.closedUnmerged;
    return { ...r, mergeRate: decided === 0 ? null : r.merged / decided };
  });
}

export function statsMarkdown(rows: TypeStats[]): string {
  if (rows.length === 0) return "この期間に AI の PR はありません。";
  return [
    "| 種類 | 出した | merge | 閉じた | 人に回した | merge 率 |",
    "|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.type} | ${String(r.opened)} | ${String(r.merged)} | ${String(r.closedUnmerged)} | ${String(r.needsHuman)} | ${
          r.mergeRate === null
            ? "-"
            : `${String(Math.round(r.mergeRate * 100))}%`
        } |`,
    ),
  ].join("\n");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parse(raw: unknown): AiPr[] {
  if (!Array.isArray(raw)) throw new Error("PR の一覧が配列でない");
  return raw.map((v): AiPr => {
    if (
      !isRecord(v) ||
      !isRecord(v.author) ||
      typeof v.author.login !== "string"
    ) {
      throw new Error("PR の形が違う");
    }
    const { number, state, createdAt } = v;
    if (typeof number !== "number" || typeof createdAt !== "string")
      throw new Error("PR の形が違う");
    if (state !== "OPEN" && state !== "CLOSED" && state !== "MERGED")
      throw new Error("PR の状態が不明");
    const labels = Array.isArray(v.labels)
      ? v.labels.flatMap((l) =>
          isRecord(l) && typeof l.name === "string" ? [l.name] : [],
        )
      : [];
    return { number, author: v.author.login, state, labels, createdAt };
  });
}

function main(): void {
  // 標準入力: gh pr list --state all --json number,author,state,labels,createdAt。引数: <App の slug> <日数>
  const [slug = "", days = "30"] = process.argv.slice(2);
  if (slug === "") {
    process.stdout.write(
      "App の slug（変数 AUTOMATION_APP_SLUG）が無いので、AI の PR を数えられません。\n",
    );
    return;
  }
  const since = new Date(Date.now() - Number(days) * 24 * 60 * 60 * 1000);
  const rows = aiPrStats(
    parse(JSON.parse(readFileSync(0, "utf8"))),
    slug,
    since,
  );
  process.stdout.write(`${statsMarkdown(rows)}\n`);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
