// 毎晩の自動修正で、どの Issue を直すかを選ぶ（docs/superpowers/specs/2026-11-29-dev-automation-design.md）。
// 誰の書き込みを信用するかをプロンプトではなくここで決める。公開リポジトリなので、他人の Issue や PR では動かない。
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type IssueInfo = {
  number: number;
  author: string;
  labels: string[];
  createdAt: string;
};
export type PrInfo = {
  number: number;
  author: string;
  body: string;
  state: "OPEN" | "CLOSED" | "MERGED";
};
export type PickOptions = {
  owner: string;
  appSlug: string;
  repo: string;
  maxOpenAiPrs: number;
};
export type PickResult =
  | { kind: "pick"; issue: number; staleIssues: number[] }
  | { kind: "skip"; reason: string; staleIssues: number[] };

const EXCLUDED_LABELS = ["needs-human", "wontfix", "question"];
const RANK_LABELS = [
  "auto:next",
  "priority:high",
  "priority:medium",
  "priority:low",
];

// gh は App のボットを app/<slug>、REST や画面は <slug>[bot] と書くので、どちらも同じ相手とみなす。
// 素の <slug> は同じ名前の人のアカウントと区別できないので信用しない（人の login には / や [ が使えない）
export function sameActor(
  login: string,
  owner: string,
  appSlug: string,
): "owner" | "app" | null {
  if (login === owner) return "owner";
  if (login === `app/${appSlug}` || login === `${appSlug}[bot]`) return "app";
  return null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function closingRefs(body: string, repo: string): number[] {
  const r = escapeRe(repo);
  // キーワードの後ろの参照先: #n、owner/repo#n、Issue の URL。後ろが数字の続きなら別の番号なので切らない
  const target = `(?:(?<own>${r})#(?<n2>\\d+)|https://github\\.com/(?<url>${r})/issues/(?<n3>\\d+)|(?<other>[\\w.-]+/[\\w.-]+)#\\d+|#(?<n1>\\d+))(?!\\d)`;
  const re = new RegExp(
    `\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\b:?\\s+${target}`,
    "gi",
  );
  const found: number[] = [];
  for (const m of body.matchAll(re)) {
    const g = m.groups ?? {};
    const n = g.n1 ?? g.n2 ?? g.n3;
    if (n !== undefined) found.push(Number(n));
  }
  return found;
}

function rank(labels: string[]): number {
  const i = RANK_LABELS.findIndex((l) => labels.includes(l));
  return i === -1 ? RANK_LABELS.length : i;
}

export function pickIssue(
  issues: IssueInfo[],
  prs: PrInfo[],
  opts: PickOptions,
): PickResult {
  const actor = (login: string) => sameActor(login, opts.owner, opts.appSlug);
  const trustedPrs = prs.filter((p) => actor(p.author) !== null);

  const blocked = new Set(
    trustedPrs
      .filter((p) => p.state === "OPEN")
      .flatMap((p) => closingRefs(p.body, opts.repo)),
  );
  const abandoned = new Set(
    trustedPrs
      .filter((p) => p.state === "CLOSED" && actor(p.author) === "app")
      .flatMap((p) => closingRefs(p.body, opts.repo)),
  );

  // 所有者が auto:next を付けたら、人に回した（needs-human）Issue でも選ぶ。wontfix・question は除いたまま
  const candidates = issues.filter(
    (i) =>
      actor(i.author) !== null &&
      !i.labels.some(
        (l) =>
          EXCLUDED_LABELS.includes(l) &&
          !(l === "needs-human" && i.labels.includes("auto:next")),
      ),
  );
  const staleIssues = candidates
    .filter((i) => abandoned.has(i.number) && !i.labels.includes("auto:next"))
    .map((i) => i.number);

  const openAiPrs = prs.filter(
    (p) => p.state === "OPEN" && actor(p.author) === "app",
  ).length;
  if (openAiPrs >= opts.maxOpenAiPrs) {
    return {
      kind: "skip",
      reason: `AI の未 merge の PR が ${openAiPrs} 本あるので休む`,
      staleIssues,
    };
  }

  const pickable = candidates
    .filter((i) => !blocked.has(i.number) && !staleIssues.includes(i.number))
    .sort(
      (a, b) =>
        rank(a.labels) - rank(b.labels) ||
        a.createdAt.localeCompare(b.createdAt),
    );
  const first = pickable[0];
  if (first === undefined)
    return { kind: "skip", reason: "直せる Issue が無い", staleIssues };
  return { kind: "pick", issue: first.number, staleIssues };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function login(v: unknown): string {
  if (!isRecord(v) || typeof v.login !== "string")
    throw new Error("author.login が無い");
  return v.login;
}

function num(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v))
    throw new Error(`${what} が整数でない`);
  return v;
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string") throw new Error(`${what} が文字列でない`);
  return v;
}

function array(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new Error(`${what} が配列でない`);
  return v;
}

export function parseGhJson(raw: string): {
  issues: IssueInfo[];
  prs: PrInfo[];
} {
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data)) throw new Error("入力がオブジェクトでない");
  const issues = array(data.issues, "issues").map((v): IssueInfo => {
    if (!isRecord(v)) throw new Error("issue がオブジェクトでない");
    return {
      number: num(v.number, "issue.number"),
      author: login(v.author),
      labels: array(v.labels, "issue.labels").map((l) => {
        if (!isRecord(l)) throw new Error("label がオブジェクトでない");
        return str(l.name, "label.name");
      }),
      createdAt: str(v.createdAt, "issue.createdAt"),
    };
  });
  const prs = array(data.prs, "prs").map((v): PrInfo => {
    if (!isRecord(v)) throw new Error("pr がオブジェクトでない");
    const state = v.state;
    if (state !== "OPEN" && state !== "CLOSED" && state !== "MERGED")
      throw new Error("pr.state が不明");
    return {
      number: num(v.number, "pr.number"),
      author: login(v.author),
      // 本文の無い PR は gh が null を返す
      body: v.body === null ? "" : str(v.body, "pr.body"),
      state,
    };
  });
  return { issues, prs };
}

function env(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") throw new Error(`環境変数 ${name} が無い`);
  return v;
}

function main(): void {
  const { issues, prs } = parseGhJson(readFileSync(env("PICK_INPUT"), "utf8"));
  const result = pickIssue(issues, prs, {
    owner: env("OWNER"),
    appSlug: env("APP_SLUG"),
    repo: env("REPO"),
    maxOpenAiPrs: Number(env("MAX_OPEN_AI_PRS")),
  });
  const lines = [
    `issue=${result.kind === "pick" ? String(result.issue) : ""}`,
    `stale=${result.staleIssues.join(",")}`,
    `reason=${result.kind === "pick" ? `#${String(result.issue)} を選んだ` : result.reason}`,
  ];
  appendFileSync(env("GITHUB_OUTPUT"), `${lines.join("\n")}\n`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
