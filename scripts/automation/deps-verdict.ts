// Task 1〜5 で集めた事実から、合格・不合格の判定と PR コメントを組み立てる。
// 事実の中身は外部（パッケージの作者や PR の作者）が書けるので、コメントや理由には
// 決まった文・数値・形を確かめた名前だけを入れ、外から来た文字列はそのまま写さない。
import {
  ACTION_REPO_RE,
  NAME_RE,
  SEMVER_RE,
  SHA_RE,
  bumpKind,
} from "./deps-lockfile.ts";
import type { Change } from "./deps-lockfile.ts";
import type { Publisher, VersionInfo } from "./deps-registry.ts";
import type { InstallHooks } from "./deps-tarball.ts";
import type { ActionChange } from "./deps-actions.ts";

type Failed = { error: string };

export type NpmFacts = {
  change: Change;
  fromInfo: VersionInfo | Failed | null;
  toInfo: VersionInfo | Failed;
  fromHooks: InstallHooks | Failed | null;
  toHooks: InstallHooks | Failed;
  advisories: string[] | Failed;
};
export type ActionFacts = {
  change: ActionChange;
  commit: { reachable: boolean; ageDays: number } | Failed;
};
export type Row = {
  subject: string;
  check: string;
  ok: boolean;
  detail: string;
};
export type PackageLine = {
  name: string;
  from: string | null;
  to: string;
  dev: boolean;
  bump: "major" | "minor" | "patch" | "other" | "new";
  provenance: boolean;
  repository: string | null;
};
export type ChecksState = { ok: boolean; failed: string[]; pending: string[] };
export type DepsVerdict = {
  sha: string;
  pass: boolean;
  rows: Row[];
  reasons: string[];
  packages: PackageLine[];
  actions: ActionChange[];
  checks: ChecksState;
};

export const EXPECTED_CHECKS = [
  "test",
  "e2e",
  "e2e-webkit",
  "lighthouse",
] as const;

const CI_PATH = ".github/workflows/ci.yml";
const DAY_MS = 86_400_000;
const MIN_DAYS = 14;
const UNNAMED = "(形の合わない名前)";
const FETCH_FAILED = "取れなかった";
const MARKER = "<!-- deps-check -->";
const SCREENS_URL_RE =
  /^https:\/\/github\.com\/KitagawaFuuga\/fare-map\/actions\/runs\/\d+$/;
const USAGE_PATH_RE = /^[A-Za-z0-9_./@()[\]+-]+$/;
const USAGE_DIR_RE = /^(app|components|hooks|lib|scripts)\/.*\.tsx?$/;
const MAX_USAGE_FILES = 20;
const PUBLISHER_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,49}$/;

const CHECK_AGE = "公開から14日";
const CHECK_PUBLISHER = "公開した人が同じ";
const CHECK_SIGNATURE = "registry の署名";
const CHECK_HOOKS = "インストール時の動きが増えていない";
const CHECK_ADVISORY = "既知の脆弱性（high 以上）なし";
const CHECK_REACHABLE = "既定のブランチからたどれる";
const CHECK_COMMIT_AGE = "commit から14日（commit の自己申告の日付）";
const CHECK_HAS_PREVIOUS = "前の版がある";
const CHECK_REGISTRY_KEYS = "registry の鍵が一覧と同じ";
const REGISTRY_SUBJECT = "registry";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFailed(v: unknown): v is Failed {
  return isRecord(v) && typeof v.error === "string";
}

// ---- CI の check-run ----

function timeOf(v: unknown): number {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  // 読めない・無い開始時刻は、待機中の再実行とみなして最新扱いにする
  return Number.isNaN(t) ? Infinity : t;
}

type CheckRun = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: number;
};

export function checkRunsState(
  checkRuns: unknown,
  ciRuns: unknown,
  sha: string,
): ChecksState {
  // 判定に使える check_suite は、ci.yml の、この sha の run のものだけ
  const suites = new Set<number>();
  if (isRecord(ciRuns) && Array.isArray(ciRuns.workflow_runs)) {
    for (const r of ciRuns.workflow_runs as unknown[]) {
      if (
        isRecord(r) &&
        r.path === CI_PATH &&
        r.head_sha === sha &&
        typeof r.check_suite_id === "number"
      ) {
        suites.add(r.check_suite_id);
      }
    }
  }
  const newest = new Map<string, CheckRun>();
  if (isRecord(checkRuns) && Array.isArray(checkRuns.check_runs)) {
    for (const c of checkRuns.check_runs as unknown[]) {
      if (!isRecord(c)) continue;
      if (typeof c.name !== "string") continue;
      if (!(EXPECTED_CHECKS as readonly string[]).includes(c.name)) continue;
      if (!isRecord(c.app) || c.app.slug !== "github-actions") continue;
      if (!isRecord(c.check_suite) || typeof c.check_suite.id !== "number") {
        continue;
      }
      if (!suites.has(c.check_suite.id)) continue;
      const cur: CheckRun = {
        id: typeof c.id === "number" ? c.id : 0,
        name: c.name,
        status: typeof c.status === "string" ? c.status : "",
        conclusion: typeof c.conclusion === "string" ? c.conclusion : null,
        startedAt: timeOf(c.started_at),
      };
      const prev = newest.get(c.name);
      if (
        !prev ||
        cur.startedAt > prev.startedAt ||
        (cur.startedAt === prev.startedAt && cur.id > prev.id)
      ) {
        newest.set(c.name, cur);
      }
    }
  }
  const failed: string[] = [];
  const pending: string[] = [];
  for (const name of EXPECTED_CHECKS) {
    const c = newest.get(name);
    if (!c || c.status !== "completed") pending.push(name);
    else if (c.conclusion !== "success") failed.push(name);
  }
  return { ok: failed.length === 0 && pending.length === 0, failed, pending };
}

// ---- 判定 ----

function normalizeRepo(repository: string | null): string | null {
  if (repository === null) return null;
  const prefix = "https://github.com/";
  if (!repository.startsWith(prefix)) return null;
  const repo = repository.slice(prefix.length);
  if (!ACTION_REPO_RE.test(repo)) return null;
  const last = repo.split("/")[1];
  if (last === "." || last === "..") return null;
  return repo;
}

function validSubject(name: string, version: string): string | null {
  return NAME_RE.test(name) && SEMVER_RE.test(version)
    ? `${name}@${version}`
    : null;
}

function hooksIncreased(from: InstallHooks, to: InstallHooks): boolean {
  if (to.bindingGyp && !from.bindingGyp) return true;
  return to.scripts.some((s) => !from.scripts.includes(s));
}

// 名前は registry から来るので、形を確かめたものだけ code span で出す。
// trusted publishing の名前は「GitHub Actions」のように空白を含む
function publisherLabel(p: Publisher): string {
  if (!PUBLISHER_RE.test(p.name)) return "名前の形が合わない";
  return p.trustedPublisherId === null
    ? `\`${p.name}\``
    : `\`${p.name}\`（trusted publishing）`;
}

function publisherChange(a: Publisher, b: Publisher): string {
  // 名前が同じで違うなら、trusted publishing の id だけが変わった
  if (a.name === b.name) {
    const name = PUBLISHER_RE.test(b.name)
      ? `\`${b.name}\``
      : "名前の形が合わない";
    return `${name}（trusted publishing の設定が変わった）`;
  }
  return `${publisherLabel(a)} → ${publisherLabel(b)}`;
}

function npmRows(f: NpmFacts, now: Date): Row[] {
  const { change } = f;
  const subject = validSubject(change.name, change.to.version);
  if (subject === null) {
    return [
      {
        subject: UNNAMED,
        check: "名前と版の形",
        ok: false,
        detail: "形が合わない",
      },
    ];
  }
  const row = (check: string, ok: boolean, detail: string): Row => ({
    subject,
    check,
    ok,
    detail,
  });
  const failedRow = (check: string) => row(check, false, FETCH_FAILED);
  const rows: Row[] = [];
  const isNew = change.from === null;

  // 公開から14日
  if (isFailed(f.toInfo)) rows.push(failedRow(CHECK_AGE));
  else {
    const days = Math.floor(
      (now.getTime() - f.toInfo.publishedAt.getTime()) / DAY_MS,
    );
    if (Number.isFinite(days)) {
      rows.push(row(CHECK_AGE, days >= MIN_DAYS, `${days}日`));
    } else rows.push(failedRow(CHECK_AGE));
  }

  // 公開した人が同じ
  if (isNew) rows.push(row(CHECK_PUBLISHER, false, "新しく増えた"));
  else if (isFailed(f.toInfo) || f.fromInfo === null || isFailed(f.fromInfo)) {
    rows.push(failedRow(CHECK_PUBLISHER));
  } else {
    const a = f.fromInfo.publisher;
    const b = f.toInfo.publisher;
    const same =
      a.name === b.name && a.trustedPublisherId === b.trustedPublisherId;
    rows.push(
      row(CHECK_PUBLISHER, same, same ? "同じ" : publisherChange(a, b)),
    );
  }

  // registry の署名
  if (isFailed(f.toInfo)) rows.push(failedRow(CHECK_SIGNATURE));
  else {
    rows.push(
      row(
        CHECK_SIGNATURE,
        f.toInfo.signatureOk,
        f.toInfo.signatureOk ? "確かめられた" : "確かめられない",
      ),
    );
  }

  // インストール時の動き
  if (isFailed(f.toHooks)) rows.push(failedRow(CHECK_HOOKS));
  else if (isNew) {
    const any =
      f.toHooks.scripts.length > 0 ||
      f.toHooks.bindingGyp ||
      change.to.hasInstallScript;
    rows.push(row(CHECK_HOOKS, !any, any ? "新しい部品に動きがある" : "無い"));
  } else if (f.fromHooks === null || isFailed(f.fromHooks)) {
    rows.push(failedRow(CHECK_HOOKS));
  } else {
    const more =
      hooksIncreased(f.fromHooks, f.toHooks) ||
      (change.to.hasInstallScript && !change.from?.hasInstallScript);
    rows.push(row(CHECK_HOOKS, !more, more ? "増えた" : "増えていない"));
  }

  // 脆弱性。助言の本文は外から来るので件数だけ
  if (isFailed(f.advisories)) rows.push(failedRow(CHECK_ADVISORY));
  else {
    const n = f.advisories.length;
    rows.push(row(CHECK_ADVISORY, n === 0, `${n}件`));
  }
  return rows;
}

function actionRows(f: ActionFacts): Row[] {
  const { repo, toSha } = f.change;
  if (!ACTION_REPO_RE.test(repo) || !SHA_RE.test(toSha)) {
    return [
      {
        subject: UNNAMED,
        check: "名前と版の形",
        ok: false,
        detail: "形が合わない",
      },
    ];
  }
  const row = (check: string, ok: boolean, detail: string): Row => ({
    subject: repo,
    check,
    ok,
    detail,
  });
  if (isFailed(f.commit)) {
    return [
      row(CHECK_REACHABLE, false, FETCH_FAILED),
      row(CHECK_COMMIT_AGE, false, FETCH_FAILED),
    ];
  }
  const { reachable, ageDays } = f.commit;
  const ageOk = Number.isFinite(ageDays) && ageDays >= MIN_DAYS;
  // npm の新規の部品と同じく、前の版と比べられないものは人に回す
  const fromRows =
    f.change.fromSha === null
      ? [row(CHECK_HAS_PREVIOUS, false, "新しく増えた")]
      : [];
  return [
    ...fromRows,
    row(
      CHECK_REACHABLE,
      reachable === true,
      reachable ? "たどれる" : "たどれない",
    ),
    row(
      CHECK_COMMIT_AGE,
      ageOk,
      Number.isFinite(ageDays) ? `${Math.floor(ageDays)}日` : FETCH_FAILED,
    ),
  ];
}

function packageLine(f: NpmFacts): PackageLine {
  const { change } = f;
  const info = isFailed(f.toInfo) ? null : f.toInfo;
  return {
    name: change.name,
    from: change.from?.version ?? null,
    to: change.to.version,
    dev: change.to.dev,
    bump: change.from
      ? bumpKind(change.from.version, change.to.version)
      : "new",
    provenance: info?.hasProvenance ?? false,
    repository: info?.repository ?? null,
  };
}

function uniqueBy<T>(items: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((t) => {
    const k = key(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function rowReason(r: Row, subject: string): string {
  return `${subject}: ${r.check}（${r.detail}）`;
}

export function decide(input: {
  sha: string;
  npm: NpmFacts[];
  actions: ActionFacts[];
  problems: string[];
  checks: ChecksState;
  now: Date;
  registryKeysOk: boolean | "unknown";
}): DepsVerdict {
  // 同じ部品・同じ版が lockfile の別の場所に入っていると、同じ行が並ぶので1つにする。
  // 形の合わない名前は元の名前を出せず見分けられないので、数が分かるようにまとめない
  let unnamed = 0;
  const rows = uniqueBy(
    [
      ...input.npm.flatMap((f) => npmRows(f, input.now)),
      ...input.actions.flatMap((f) => actionRows(f)),
    ],
    (r) =>
      r.subject === UNNAMED
        ? `unnamed:${unnamed++}`
        : JSON.stringify([r.subject, r.check, r.ok, r.detail]),
  );
  // 鍵が差し替わった・確かめられないときは署名の確認そのものを信用できないので、どの PR も通さない
  if (input.registryKeysOk === false || input.registryKeysOk === "unknown") {
    rows.push({
      subject: REGISTRY_SUBJECT,
      check: CHECK_REGISTRY_KEYS,
      ok: false,
      detail: input.registryKeysOk === false ? "変わった" : FETCH_FAILED,
    });
  }
  const reasons: string[] = [];
  if (input.npm.length === 0 && input.actions.length === 0) {
    reasons.push("変わった部品が見つからない");
  }
  for (const r of rows) {
    if (!r.ok) reasons.push(rowReason(r, r.subject));
  }
  if (
    rows.some(
      (r) => !r.ok && r.check === CHECK_ADVISORY && r.detail !== FETCH_FAILED,
    )
  ) {
    reasons.push(
      "脆弱性は、直した版が別の PR で Dependabot から出ていることが多い。そちらを先に見る",
    );
  }
  // problems の本文は PR の作者が書ける文字列を含みうるので、件数だけ書く
  if (input.problems.length > 0) {
    reasons.push(
      `lockfile に信用できない形の項目がある（${input.problems.length}件）`,
    );
  }
  const { failed, pending } = input.checks;
  if (!input.checks.ok) {
    const parts: string[] = [];
    if (failed.length > 0) parts.push(`失敗: ${failed.join(", ")}`);
    if (pending.length > 0) parts.push(`未完了: ${pending.join(", ")}`);
    reasons.push(`CI が通っていない（${parts.join(" / ")}）`);
  }
  const pass =
    rows.length > 0 &&
    rows.every((r) => r.ok) &&
    input.problems.length === 0 &&
    input.checks.ok;
  return {
    sha: input.sha,
    pass,
    rows,
    reasons,
    packages: uniqueBy(input.npm.map(packageLine), (p) =>
      JSON.stringify([p.name, p.from, p.to, p.dev]),
    ),
    actions: input.actions.map((a) => a.change),
    checks: input.checks,
  };
}

// ---- 資料 ----

// 外から来た文章を、通知・リンク・画像・HTML にならない形にする
export function neutralizeProse(text: string): string {
  let s = text;
  // タグを外した結果、別の HTML が組み上がることがあるので、変わらなくなるまで繰り返す
  for (;;) {
    const next = s.replace(/<!--[\s\S]*?(-->|$)/g, "").replace(/<[^<>]*>/g, "");
    if (next === s) break;
    s = next;
  }
  s = s
    .replace(/</g, "<​")
    .replace(/@/g, "@​")
    .replace(/!\[/g, "!​[")
    .replace(/\]\(/g, "]​(")
    .replace(/(https?):\/\//gi, "$1[:]//")
    .replace(/www\./gi, "www​.");
  return s.slice(0, 600);
}

// 検索語を正規表現に埋め込む。スコープ付き名の . などを文字として扱う
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

export function usageOf(
  names: string[],
  files: Record<string, string>,
): Record<string, string[]> {
  const paths = Object.keys(files)
    .filter((p) => USAGE_DIR_RE.test(p))
    .sort();
  const out: Record<string, string[]> = {};
  for (const name of names) {
    const re = new RegExp(
      `(?:\\bfrom\\s*|\\brequire\\s*\\(\\s*|\\bimport\\s*\\(\\s*|\\bimport\\s*)(["'])${escapeRe(name)}(?:\\/[^"']*)?\\1`,
    );
    out[name] = paths.filter((p) => re.test(files[p] ?? ""));
  }
  return out;
}

// コード表記に入れる値は、形を確かめたものだけ。バッククォートや改行は通さない
function code(v: string): string {
  return `\`${v}\``;
}

function subjectCell(subject: string): string {
  if (subject === REGISTRY_SUBJECT) return REGISTRY_SUBJECT;
  const at = subject.lastIndexOf("@");
  if (
    at > 0 &&
    NAME_RE.test(subject.slice(0, at)) &&
    SEMVER_RE.test(subject.slice(at + 1))
  ) {
    return code(subject);
  }
  return ACTION_REPO_RE.test(subject) ? code(subject) : UNNAMED;
}

function bumpLabel(b: PackageLine["bump"]): string {
  return {
    major: "メジャー",
    minor: "マイナー",
    patch: "パッチ",
    other: "その他",
    new: "新規",
  }[b];
}

export function renderComment(
  v: DepsVerdict,
  opts: {
    pr: number;
    prose: string | null;
    // prose が null のとき、なぜ載せないかを1行で書くため。省けば何も書かない
    proseDropped?: "rejected" | "unreviewed" | "missing" | null;
    usage: Record<string, string[]>;
    screensUrl: string | null;
  },
): string {
  const out: string[] = [MARKER, ""];
  const validPkgs = v.packages.filter(
    (p) => NAME_RE.test(p.name) && SEMVER_RE.test(p.to),
  );
  const hasProd = v.packages.some((p) => !p.dev);

  out.push(v.pass ? "## 結論: merge してよい" : "## 結論: merge しない", "");
  if (v.packages.length > 0) {
    out.push(
      hasProd
        ? "本番に入る部品を含みます。"
        : "本番に入る部品は無い（開発用のみ）。",
      "",
    );
  }
  if (v.actions.length > 0) {
    out.push(
      "Actions の部品は CI とデプロイのワークフローで動き、本番の秘密情報（デプロイの認証）に触れうる。",
      "",
    );
  }
  if (SHA_RE.test(v.sha)) out.push(`確かめた commit: ${code(v.sha)}`, "");
  if (!v.pass) {
    // 部品名の行は行の構造から作り直し、名前は code span に入れる
    const rowByReason = new Map(
      v.rows.filter((r) => !r.ok).map((r) => [rowReason(r, r.subject), r]),
    );
    for (const reason of v.reasons) {
      const r = rowByReason.get(reason);
      out.push(
        `- ${r ? rowReason(r, subjectCell(r.subject)) : neutralizeProse(reason)}`,
      );
    }
    out.push("");
  }
  if (opts.prose !== null && opts.prose !== "") {
    // 参照形式のリンクや見出しを防ぐため、中身は fence の中に閉じ込める
    const prose = neutralizeProse(opts.prose);
    const longest = Math.max(
      0,
      ...(prose.match(/`+/g) ?? []).map((m) => m.length),
    );
    const fence = "`".repeat(Math.max(3, longest + 1));
    out.push("### AI の説明", "", fence, prose, fence, "");
  } else if (opts.proseDropped === "rejected") {
    out.push(
      "AI の説明は、確認役の AI が判定の表と食い違う・言い過ぎていると見たので載せていません。",
      "",
    );
  } else if (opts.proseDropped === "unreviewed") {
    out.push(
      "AI の説明は、確認役の AI の確認が済まなかったので載せていません。",
      "",
    );
  } else if (opts.proseDropped === "missing") {
    out.push("AI の説明は作れなかったので、表だけを載せています。", "");
  }

  out.push("### 部品", "");
  if (v.packages.length === 0 && v.actions.length === 0) out.push("なし", "");
  else {
    out.push("| 部品 | 版 | 上がり方 | 区分 |", "| --- | --- | --- | --- |");
    for (const p of v.packages) {
      if (!NAME_RE.test(p.name) || !SEMVER_RE.test(p.to)) {
        out.push(`| ${UNNAMED} | - | - | - |`);
        continue;
      }
      const from =
        p.from !== null && SEMVER_RE.test(p.from) ? code(p.from) : "-";
      out.push(
        `| ${code(p.name)} | ${from} → ${code(p.to)} | ${bumpLabel(p.bump)} | ${p.dev ? "開発" : "本番"} |`,
      );
    }
    for (const a of v.actions) {
      if (!ACTION_REPO_RE.test(a.repo) || !SHA_RE.test(a.toSha)) {
        out.push(`| ${UNNAMED} | - | - | Actions |`);
        continue;
      }
      const from =
        a.fromSha !== null && SHA_RE.test(a.fromSha) ? code(a.fromSha) : "-";
      out.push(
        `| ${code(a.repo)} | ${from} → ${code(a.toSha)} | - | Actions |`,
      );
    }
    out.push("");
  }

  const table = (rows: Row[]): string[] => [
    "| 対象 | 確認 | 結果 | 詳細 |",
    "| --- | --- | --- | --- |",
    ...rows.map(
      (r) =>
        `| ${subjectCell(r.subject)} | ${r.check} | ${r.ok ? "合格" : "不合格"} | ${r.detail} |`,
    ),
  ];
  const failedRows = v.rows.filter((r) => !r.ok);
  const okRows = v.rows.filter((r) => r.ok);
  out.push("### 判定", "");
  if (failedRows.length === 0) out.push(...table(v.rows), "");
  else {
    // 部品が多いと合格の行で埋もれるので、落ちた行だけ見せて合格の行は畳む
    out.push(...table(failedRows), "");
    if (okRows.length > 0) {
      out.push(
        "<details>",
        `<summary>合格した確認（${okRows.length}件）</summary>`,
        "",
        ...table(okRows),
        "",
        "</details>",
        "",
      );
    }
  }
  out.push(
    v.checks.ok
      ? "挙動を見る CI（test・e2e・e2e-webkit・lighthouse）は通っています。"
      : "挙動を見る CI は、まだ全部は通っていません。",
    "挙動を見る CI が通ったことは、壊れていないことの目安です。安全の保証ではありません。",
    "",
  );

  const usageLines: string[] = [];
  for (const p of validPkgs) {
    const files = (opts.usage[p.name] ?? []).filter((f) =>
      USAGE_PATH_RE.test(f),
    );
    if (files.length === 0) continue;
    const shown = files.slice(0, MAX_USAGE_FILES).map(code).join(", ");
    const more =
      files.length > MAX_USAGE_FILES
        ? ` ほか${files.length - MAX_USAGE_FILES}件`
        : "";
    usageLines.push(`- ${code(p.name)}: ${shown}${more}`);
  }
  if (usageLines.length > 0)
    out.push("### 使っているファイル", "", ...usageLines, "");

  const links: string[] = [];
  for (const p of validPkgs) {
    links.push(
      `- ${code(p.name)}: https://www.npmjs.com/package/${p.name}/v/${p.to}`,
    );
    // 来歴の署名（attestation）の中身はまだ確かめていないので、リポジトリは名乗りとして扱う
    links.push(p.provenance ? "  - 来歴あり（中身は未検証）" : "  - 来歴なし");
    const repo = normalizeRepo(p.repository);
    if (repo !== null) {
      links.push(
        `  - 名乗っているリポジトリ（未確認）: https://github.com/${repo}`,
      );
    }
  }
  if (links.length > 0) out.push("### リンク", "", ...links, "");

  if (opts.screensUrl !== null && SCREENS_URL_RE.test(opts.screensUrl)) {
    out.push(`画面写真の実行: ${opts.screensUrl}`, "");
  }

  if (!v.pass) {
    out.push("人の確認が要るため、merge のコマンドは載せていません。", "");
  } else if (
    Number.isSafeInteger(opts.pr) &&
    opts.pr > 0 &&
    SHA_RE.test(v.sha)
  ) {
    out.push(
      "```",
      `gh pr merge ${opts.pr} --merge --admin --match-head-commit ${v.sha}`,
      "```",
      "",
    );
  } else {
    out.push(
      "merge コマンドは、PR 番号か commit の形が合わないので出さない。",
      "",
    );
  }
  out.push("main が進むと、merge の中身はこの確認の時点と変わりうる。");
  return out.join("\n") + "\n";
}
