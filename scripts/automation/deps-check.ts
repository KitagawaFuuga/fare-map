// Dependabot の PR を毎晩確かめる入口。Task 1〜6 の部品をつなぎ、判定・AI に渡す表・コメントを作る。
// npm は動かさない。PR の中身（lockfile・workflow）はファイルとして読むだけで、registry と GitHub へは GET だけを送る。
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ACTION_REPO_RE,
  NAME_RE,
  SEMVER_RE,
  SHA_RE,
  changedPackages,
} from "./deps-lockfile.ts";
import type { LockEntry } from "./deps-lockfile.ts";
import {
  fetchPackument,
  keysMatchPinned,
  versionInfo,
} from "./deps-registry.ts";
import type { RegistryKey, VersionInfo } from "./deps-registry.ts";
import { fetchInstallHooks } from "./deps-tarball.ts";
import type { InstallHooks } from "./deps-tarball.ts";
import { highAdvisories } from "./deps-advisories.ts";
import type { Pkg } from "./deps-advisories.ts";
import { changedActions, checkActionCommit } from "./deps-actions.ts";
import type { ActionChange } from "./deps-actions.ts";
import { proseDropReason, proseOrNull } from "./deps-prose.ts";
import {
  EXPECTED_CHECKS,
  checkRunsState,
  decide,
  renderComment,
  usageOf,
} from "./deps-verdict.ts";
import type {
  ActionFacts,
  ChecksState,
  DepsVerdict,
  NpmFacts,
  PackageLine,
  Row,
} from "./deps-verdict.ts";

const REPO = "KitagawaFuuga/fare-map";
const MARKER = "<!-- deps-check -->";
const DEPENDABOT_APP = "app/dependabot";
const DEPENDABOT_USER = "dependabot[bot]";
const WEB_FLOW = "web-flow";
const READY = "ready-to-merge";
const NEEDS_HUMAN = "needs-human";

const MAX_PRS = 5;
const REGISTRY_CONCURRENCY = 4;
// 1ページで全部を取れなかったら、全部のコミットを確かめたとは言えない
const MAX_COMMITS = 100;
// gh api に渡すパスは repos/ で始まる決まった文字だけ。「..」の区間で別の API に抜けさせない
const GH_PATH_RE = /^repos\/[A-Za-z0-9._%/?=&-]+$/;
const DOT_SEGMENT_RE = /(^|\/)\.\.(\/|$)/;

type Failed = { error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFailed(v: unknown): v is Failed {
  return isRecord(v) && typeof v.error === "string";
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

function loginOf(v: unknown): unknown {
  return isRecord(v) ? v.login : undefined;
}

function byDependabot(c: unknown): boolean {
  if (!isRecord(c)) return false;
  const commit = c.commit;
  const verification = isRecord(commit) ? commit.verification : undefined;
  return (
    loginOf(c.author) === DEPENDABOT_USER &&
    loginOf(c.committer) === WEB_FLOW &&
    isRecord(verification) &&
    verification.verified === true
  );
}

export async function eligiblePrs(
  prs: unknown,
  commitsOf: (n: number) => Promise<unknown>,
): Promise<{
  eligible: { number: number; sha: string }[];
  humanPushed: number[];
}> {
  const eligible: { number: number; sha: string }[] = [];
  const humanPushed: number[] = [];
  if (!Array.isArray(prs)) return { eligible, humanPushed };
  for (const p of prs) {
    if (!isRecord(p)) continue;
    const { number, headRefOid } = p;
    if (
      !isPositiveInt(number) ||
      typeof headRefOid !== "string" ||
      !SHA_RE.test(headRefOid) ||
      p.isCrossRepository !== false ||
      loginOf(p.author) !== DEPENDABOT_APP
    ) {
      continue;
    }
    let commits: unknown;
    try {
      commits = await commitsOf(number);
    } catch {
      commits = null;
    }
    // 取れない・空・1ページに収まらない・1つでも Dependabot 以外のコミットがあれば、人に回す
    const ok =
      Array.isArray(commits) &&
      commits.length > 0 &&
      commits.length < MAX_COMMITS &&
      commits.every(byDependabot);
    if (ok) eligible.push({ number, sha: headRefOid });
    else humanPushed.push(number);
  }
  return { eligible, humanPushed };
}

export function labelPlan(
  current: string[],
  verdict: { pass: boolean } | "humanPushed",
): { add: string[]; remove: string[] } {
  const pass = verdict !== "humanPushed" && verdict.pass === true;
  const want = pass ? READY : NEEDS_HUMAN;
  const drop = pass ? NEEDS_HUMAN : READY;
  return {
    add: current.includes(want) ? [] : [want],
    remove: current.includes(drop) ? [drop] : [],
  };
}

// 1晩の上限。黙って落とさないよう、古い（番号の小さい）順に残し、残りは skipped で返す
export function capPrs(
  eligible: { number: number; sha: string }[],
  max: number,
): { eligible: { number: number; sha: string }[]; skipped: number[] } {
  const sorted = [...eligible].sort((a, b) => a.number - b.number);
  return {
    eligible: sorted.slice(0, max),
    skipped: sorted.slice(max).map((p) => p.number),
  };
}

// 判定のファイルの中身からラベルを決める。読めない判定は通さない
export function verdictLabelPlan(
  current: string[],
  verdictRaw: unknown,
): { add: string[]; remove: string[] } {
  return labelPlan(current, { pass: parseVerdict(verdictRaw)?.pass === true });
}

// ---- 判定のファイルを読む ----

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === "string");
}

function isRow(v: unknown): v is Row {
  return (
    isRecord(v) &&
    typeof v.subject === "string" &&
    typeof v.check === "string" &&
    typeof v.ok === "boolean" &&
    typeof v.detail === "string"
  );
}

const BUMPS = ["major", "minor", "patch", "other", "new"];

function isPackageLine(v: unknown): v is PackageLine {
  return (
    isRecord(v) &&
    typeof v.name === "string" &&
    (v.from === null || typeof v.from === "string") &&
    typeof v.to === "string" &&
    typeof v.dev === "boolean" &&
    typeof v.bump === "string" &&
    BUMPS.includes(v.bump) &&
    typeof v.provenance === "boolean" &&
    (v.repository === null || typeof v.repository === "string")
  );
}

function isActionChange(v: unknown): v is ActionChange {
  return (
    isRecord(v) &&
    typeof v.repo === "string" &&
    (v.fromSha === null || typeof v.fromSha === "string") &&
    typeof v.toSha === "string"
  );
}

function isChecks(v: unknown): v is ChecksState {
  return (
    isRecord(v) &&
    typeof v.ok === "boolean" &&
    isStringArray(v.failed) &&
    isStringArray(v.pending)
  );
}

export function parseVerdict(raw: unknown): DepsVerdict | null {
  if (!isRecord(raw)) return null;
  const { sha, pass, rows, reasons, packages, actions, checks } = raw;
  if (
    typeof sha !== "string" ||
    typeof pass !== "boolean" ||
    !Array.isArray(rows) ||
    !rows.every(isRow) ||
    !isStringArray(reasons) ||
    !Array.isArray(packages) ||
    !packages.every(isPackageLine) ||
    !Array.isArray(actions) ||
    !actions.every(isActionChange) ||
    !isChecks(checks)
  ) {
    return null;
  }
  return { sha, pass, rows, reasons, packages, actions, checks };
}

// ---- AI に渡す表 ----

export type TableLine = {
  name: string;
  from: string | null;
  to: string;
  bump: PackageLine["bump"];
  dev: boolean;
  ageDays: number | null;
  checks: Record<string, boolean>;
};
export type TableAction = {
  repo: string;
  ageDays: number | null;
  checks: Record<string, boolean>;
};
export type DepsTable = {
  pass: boolean;
  registryKeysOk: boolean;
  ci: Record<string, boolean>;
  packages: TableLine[];
  actions: TableAction[];
  unnamed: number;
};

const AGE_CHECKS = [
  "公開から14日",
  "commit から14日（commit の自己申告の日付）",
];
// 確認の名前は deps-verdict.ts の決まった文。念のため、文字種を絞ったものだけを AI に渡す
const CHECK_NAME_RE =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー（）A-Za-z0-9 ]{1,60}$/u;
const DAYS_RE = /^(\d{1,6})日$/;

function checksOf(
  rows: Row[],
  subject: string,
): {
  checks: Record<string, boolean>;
  ageDays: number | null;
} {
  const checks: Record<string, boolean> = {};
  let ageDays: number | null = null;
  for (const r of rows) {
    if (r.subject !== subject || !CHECK_NAME_RE.test(r.check)) continue;
    // 同じ確認が2回出たら、どれか1つでも不合格なら不合格
    checks[r.check] = (checks[r.check] ?? true) && r.ok;
    const m = AGE_CHECKS.includes(r.check) ? DAYS_RE.exec(r.detail) : null;
    if (m) ageDays = Number(m[1]);
  }
  return { checks, ageDays };
}

export function tableOf(v: DepsVerdict): DepsTable {
  const packages: TableLine[] = [];
  const actions: TableAction[] = [];
  const seen = new Set<string>();
  let unnamed = 0;
  for (const p of v.packages) {
    if (
      !NAME_RE.test(p.name) ||
      !SEMVER_RE.test(p.to) ||
      (p.from !== null && !SEMVER_RE.test(p.from))
    ) {
      unnamed++;
      continue;
    }
    const key = `${p.name}@${p.from ?? ""}@${p.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    packages.push({
      name: p.name,
      from: p.from,
      to: p.to,
      bump: p.bump,
      dev: p.dev,
      ...checksOf(v.rows, `${p.name}@${p.to}`),
    });
  }
  for (const a of v.actions) {
    if (!ACTION_REPO_RE.test(a.repo) || !SHA_RE.test(a.toSha)) {
      unnamed++;
      continue;
    }
    if (seen.has(a.repo)) continue;
    seen.add(a.repo);
    const { checks, ageDays } = checksOf(v.rows, a.repo);
    actions.push({ repo: a.repo, ageDays, checks });
  }
  const ci: Record<string, boolean> = {};
  for (const name of EXPECTED_CHECKS) {
    ci[name] =
      !v.checks.failed.includes(name) && !v.checks.pending.includes(name);
  }
  return {
    pass: v.pass,
    registryKeysOk: !v.rows.some((r) => r.subject === "registry" && !r.ok),
    ci,
    packages,
    actions,
    unnamed,
  };
}

// ---- Issue とコメント ----

export function issueBody(v: DepsVerdict, pr: number): string {
  if (!isPositiveInt(pr)) return "";
  const failed = EXPECTED_CHECKS.filter((n) => v.checks.failed.includes(n));
  if (failed.length === 0) return "";
  return [
    `<!-- deps-check-pr:${pr} -->`,
    "",
    `Dependabot の PR #${pr} で、挙動を見る CI が落ちました。`,
    "",
    ...failed.map((n) => `- \`${n}\``),
    "",
    `https://github.com/${REPO}/pull/${pr}/checks`,
    "",
  ].join("\n");
}

export function commentBody(
  verdictRaw: unknown,
  prose: unknown,
  review: unknown,
  opts: {
    pr: number;
    files: Record<string, string>;
    screensUrl: string | null;
  },
): string {
  const v = parseVerdict(verdictRaw);
  if (v === null) {
    return `${MARKER}\n\n## 結論: merge しない\n\n判定の結果を読めなかったので、人の確認に回します。\n`;
  }
  const names = v.packages.map((p) => p.name).filter((n) => NAME_RE.test(n));
  return renderComment(v, {
    pr: opts.pr,
    prose: proseOrNull(prose, review),
    proseDropped: proseDropReason(prose, review),
    usage: usageOf([...new Set(names)], opts.files),
    screensUrl: opts.screensUrl,
  });
}

const USAGE_DIRS = ["app", "components", "hooks", "lib", "scripts"];
const SOURCE_RE = /\.tsx?$/;

export function usageFiles(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules") continue;
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && SOURCE_RE.test(e.name)) {
        out[p] = readFileSync(join(root, p), "utf8");
      }
    }
  };
  for (const d of USAGE_DIRS) walk(d);
  return Object.fromEntries(
    Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

// ---- 判定に要る事実を集める ----

export type EvaluateInput = {
  sha: string;
  baseLock: unknown;
  headLock: unknown;
  baseWf: Record<string, string>;
  headWf: Record<string, string>;
  checkRuns: unknown;
  ciRuns: unknown;
  problems?: string[];
};
export type EvaluateDeps = {
  fetchFn: typeof fetch;
  gh: (path: string) => Promise<unknown>;
  now: Date;
  pinned: RegistryKey[];
};

async function safe<T>(f: () => Promise<T> | T): Promise<T | Failed> {
  try {
    return await f();
  } catch (e) {
    return { error: message(e).slice(0, 80) };
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) {
      const item = items[i];
      if (item !== undefined) out[i] = await fn(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return out;
}

export async function evaluate(
  input: EvaluateInput,
  deps: EvaluateDeps,
): Promise<DepsVerdict> {
  const { fetchFn, pinned } = deps;
  const { changes, problems } = changedPackages(input.baseLock, input.headLock);

  const packuments = new Map<string, Promise<unknown>>();
  const packumentOf = (name: string): Promise<unknown> => {
    let p = packuments.get(name);
    if (p === undefined) {
      p = safe(() => fetchPackument(name, fetchFn));
      packuments.set(name, p);
    }
    return p;
  };
  const infoOf = (name: string, e: LockEntry) =>
    safe(async (): Promise<VersionInfo | Failed> =>
      versionInfo(
        await packumentOf(name),
        name,
        e.version,
        e.integrity,
        pinned,
      ),
    );
  const hooksOf = (e: LockEntry) =>
    safe((): Promise<InstallHooks | Failed> =>
      fetchInstallHooks(e.resolved, e.integrity, fetchFn),
    );

  const valid = (name: string, version: string) =>
    NAME_RE.test(name) && SEMVER_RE.test(version);
  const pkgs: Pkg[] = [];
  const seen = new Set<string>();
  for (const c of changes) {
    const key = `${c.name}@${c.to.version}`;
    if (!valid(c.name, c.to.version) || seen.has(key)) continue;
    seen.add(key);
    pkgs.push({ name: c.name, version: c.to.version });
  }
  const advisories = await safe(() => highAdvisories(pkgs, fetchFn));

  const npm: NpmFacts[] = await mapLimit(
    changes,
    REGISTRY_CONCURRENCY,
    async (change) => {
      const { from, to } = change;
      let adv: string[] | Failed;
      if (isFailed(advisories)) adv = advisories;
      else if (!valid(change.name, to.version))
        adv = { error: "名前か版の形が不正" };
      else
        adv =
          advisories.find(
            (a) => a.name === change.name && a.version === to.version,
          )?.ids ?? [];
      return {
        change,
        fromInfo: from === null ? null : await infoOf(change.name, from),
        toInfo: await infoOf(change.name, to),
        fromHooks: from === null ? null : await hooksOf(from),
        toHooks: await hooksOf(to),
        advisories: adv,
      };
    },
  );

  const acts = changedActions(input.baseWf, input.headWf);
  const actions: ActionFacts[] = [];
  for (const change of acts.changes) {
    actions.push({
      change,
      commit: await safe(() => checkActionCommit(change, deps.gh, deps.now)),
    });
  }

  // keysMatchPinned は取得の失敗も false にするので、応答が届いたかを横で見て「取れなかった」と分ける
  let keysFetched = false;
  const watchedFetch = (async (...a: Parameters<typeof fetch>) => {
    const res = await fetchFn(...a);
    keysFetched = res.ok;
    return res;
  }) as typeof fetch;
  const keysOk = await safe(() => keysMatchPinned(watchedFetch, pinned));
  return decide({
    sha: input.sha,
    npm,
    actions,
    problems: [...(input.problems ?? []), ...problems, ...acts.problems],
    checks: checkRunsState(input.checkRuns, input.ciRuns, input.sha),
    now: deps.now,
    registryKeysOk: keysOk === true ? true : keysFetched ? false : "unknown",
  });
}

// ---- GitHub への読み取り ----

export function isGhPath(path: string): boolean {
  return GH_PATH_RE.test(path) && !DOT_SEGMENT_RE.test(path);
}

export function ghApi(path: string): unknown {
  if (!isGhPath(path)) return { error: "gh api のパスの形が不正" };
  try {
    // shell を通さない。パスは上の形を確かめたものだけ
    const out = execFileSync("gh", ["api", path], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(out) as unknown;
  } catch (e) {
    return { error: `gh api が失敗した: ${message(e).slice(0, 80)}` };
  }
}

// checkActionCommit は throw を { error } に変えるので、失敗は throw で渡す
async function ghOrThrow(path: string): Promise<unknown> {
  const r = ghApi(path);
  if (isFailed(r)) throw new Error(r.error);
  return r;
}

// ---- CLI ----

type Args = Map<string, string>;

function parseArgs(argv: string[]): Args | null {
  const args: Args = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === undefined || !k.startsWith("--") || v === undefined) return null;
    args.set(k.slice(2), v);
  }
  return args;
}

function readJson(path: string | URL): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

function readDir(dir: string): Record<string, string> | null {
  try {
    const out: Record<string, string> = {};
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isFile()) out[e.name] = readFileSync(join(dir, e.name), "utf8");
    }
    return out;
  } catch {
    return null;
  }
}

function readPinnedKeys(): RegistryKey[] {
  const raw = readJson(new URL("npm-registry-keys.json", import.meta.url));
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((k): RegistryKey[] =>
    isRecord(k) &&
    typeof k.keyid === "string" &&
    typeof k.key === "string" &&
    (k.expires === null || typeof k.expires === "string")
      ? [{ keyid: k.keyid, key: k.key, expires: k.expires }]
      : [],
  );
}

function prNumber(s: string | undefined): number | null {
  if (s === undefined || !/^[1-9][0-9]{0,8}$/.test(s)) return null;
  return Number(s);
}

const USAGE = `使い方:
  deps-check.ts list --prs F
  deps-check.ts evaluate --sha S --base-lock F --head-lock F --base-wf DIR --head-wf DIR --check-runs F --ci-runs F
  deps-check.ts table --verdict F
  deps-check.ts render --verdict F --prose F|- --review F|- --pr N --usage-root DIR [--screens-url U]
  deps-check.ts label-plan --current F (--verdict F | --human-pushed yes)
  deps-check.ts issue-body --verdict F --pr N
`;

function need(args: Args, keys: string[]): string[] | null {
  const out: string[] = [];
  for (const k of keys) {
    const v = args.get(k);
    if (v === undefined) return null;
    out.push(v);
  }
  return out;
}

function print(v: unknown): void {
  process.stdout.write(`${typeof v === "string" ? v : JSON.stringify(v)}\n`);
}

async function runEvaluate(args: Args): Promise<boolean> {
  const got = need(args, [
    "sha",
    "base-lock",
    "head-lock",
    "base-wf",
    "head-wf",
    "check-runs",
    "ci-runs",
  ]);
  if (got === null) return false;
  const [sha, baseLock, headLock, baseWf, headWf, checkRuns, ciRuns] = got;
  if (sha === undefined || !SHA_RE.test(sha)) return false;
  const problems: string[] = [];
  const wf = (dir: string | undefined) => {
    const files = dir === undefined ? null : readDir(dir);
    if (files === null) problems.push("workflow のディレクトリを読めない");
    return files ?? {};
  };
  const input: EvaluateInput = {
    sha,
    baseLock: baseLock === undefined ? null : readJson(baseLock),
    headLock: headLock === undefined ? null : readJson(headLock),
    baseWf: wf(baseWf),
    headWf: wf(headWf),
    checkRuns: checkRuns === undefined ? null : readJson(checkRuns),
    ciRuns: ciRuns === undefined ? null : readJson(ciRuns),
    problems,
  };
  const now = new Date();
  let verdict: DepsVerdict;
  try {
    verdict = await evaluate(input, {
      fetchFn: fetch,
      gh: ghOrThrow,
      now,
      pinned: readPinnedKeys(),
    });
  } catch {
    // 想定外の失敗でも、通さない判定を出して終わる
    verdict = decide({
      sha,
      npm: [],
      actions: [],
      problems: ["判定の途中で止まった"],
      checks: { ok: false, failed: [], pending: [...EXPECTED_CHECKS] },
      now,
      registryKeysOk: "unknown",
    });
  }
  print(verdict);
  return true;
}

async function runList(args: Args): Promise<boolean> {
  const prs = args.get("prs");
  if (prs === undefined) return false;
  const { eligible, humanPushed } = await eligiblePrs(
    readJson(prs),
    async (n) =>
      ghApi(`repos/${REPO}/pulls/${n}/commits?per_page=${MAX_COMMITS}`),
  );
  print({ ...capPrs(eligible, MAX_PRS), humanPushed });
  return true;
}

function runTable(args: Args): boolean {
  const file = args.get("verdict");
  if (file === undefined) return false;
  const v = parseVerdict(readJson(file));
  if (v === null) {
    process.stderr.write("判定のファイルを読めない\n");
    process.exitCode = 1;
    return true;
  }
  print(tableOf(v));
  return true;
}

function runRender(args: Args): boolean {
  const got = need(args, ["verdict", "prose", "review", "pr", "usage-root"]);
  if (got === null) return false;
  const [verdict, prose, review, prStr, root] = got;
  const pr = prNumber(prStr);
  if (pr === null || verdict === undefined || root === undefined) return false;
  const opt = (f: string | undefined) =>
    f === undefined || f === "-" ? null : readJson(f);
  print(
    commentBody(readJson(verdict), opt(prose), opt(review), {
      pr,
      files: usageFiles(root),
      screensUrl: args.get("screens-url") ?? null,
    }).replace(/\n$/, ""),
  );
  return true;
}

function runLabelPlan(args: Args): boolean {
  const current = args.get("current");
  if (current === undefined) return false;
  const raw = readJson(current);
  const labels = Array.isArray(raw)
    ? raw.filter((s): s is string => typeof s === "string")
    : [];
  if (args.get("human-pushed") === "yes") {
    print(labelPlan(labels, "humanPushed"));
    return true;
  }
  const file = args.get("verdict");
  if (file === undefined) return false;
  print(verdictLabelPlan(labels, readJson(file)));
  return true;
}

function runIssueBody(args: Args): boolean {
  const file = args.get("verdict");
  const pr = prNumber(args.get("pr"));
  if (file === undefined || pr === null) return false;
  const v = parseVerdict(readJson(file));
  // 読めない判定は、CI が落ちたかどうか分からないので起票しない（コメントとラベルで人に回る）
  process.stdout.write(v === null ? "" : issueBody(v, pr));
  return true;
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  let ok = false;
  if (args !== null) {
    if (cmd === "evaluate") ok = await runEvaluate(args);
    else if (cmd === "list") ok = await runList(args);
    else if (cmd === "table") ok = runTable(args);
    else if (cmd === "render") ok = runRender(args);
    else if (cmd === "label-plan") ok = runLabelPlan(args);
    else if (cmd === "issue-body") ok = runIssueBody(args);
  }
  if (!ok) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
