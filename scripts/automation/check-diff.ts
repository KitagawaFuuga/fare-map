// AI の差分を push する前に、決まった規則で止めるかを決める。publish のジョブで main の版だけを動かす。
// 仕組みのファイル（自動化・検証の設定・AI が読む指示）に触れたら、AI が自分の検査やレビュー役を書き換えられるので止める。
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MAX_DIFF_LINES = 300;

// 先頭からの一致（ディレクトリ）と、ファイル名の一致（ルートのみ）
const PROTECTED_DIRS = [
  ".claude/",
  ".github/",
  "scripts/automation/",
  "scripts/hooks/",
  ".automation-out/",
];
const PROTECTED_ROOT_FILES: readonly RegExp[] = [
  /^probity\.config\.ts$/,
  /^vitest[^/]*\.ts$/,
  /^eslint\.config\.[^/]+$/,
  /^\.prettierrc[^/]*$/,
  /^\.prettierignore$/,
  /^tsconfig[^/]*\.json$/,
  /^playwright\.config\.[^/]+$/,
  /^stryker\.config\.[^/]+$/,
  /^lighthouserc\.json$/,
  /^package\.json$/,
  /^package-lock\.json$/,
  /^\.npmrc$/,
  /^\.mcp\.json$/,
  /^next\.config\.[^/]+$/,
  /^postcss\.config\.[^/]+$/,
  /^Dockerfile$/,
  /^docker-compose[^/]*\.ya?ml$/,
  /^\.gitattributes$/,
  /^CLAUDE\.md$/,
  /^AGENTS\.md$/,
];
export const PROTECTED: readonly string[] = [
  ...PROTECTED_DIRS.map((d) => `${d}**`),
  ...PROTECTED_ROOT_FILES.map((r) => r.source),
];

const TDD_DIRS = ["lib/", "app/", "components/", "hooks/"];
const UI_DIRS = ["app/", "components/", "hooks/"];
const TEST_FILE = /(^|\/)__tests__\/|\.test\.tsx?$|\.spec\.tsx?$/;

export function touchesProtected(paths: string[]): string[] {
  return paths.filter(
    (p) =>
      PROTECTED_DIRS.some((d) => p.startsWith(d)) ||
      PROTECTED_ROOT_FILES.some((r) => r.test(p)),
  );
}

export function touchesUi(paths: string[]): boolean {
  return paths.some(
    (p) => UI_DIRS.some((d) => p.startsWith(d)) || p.endsWith(".css"),
  );
}

export function touchesTddDirs(paths: string[]): boolean {
  return paths.some((p) => TDD_DIRS.some((d) => p.startsWith(d)));
}

type NumstatRow = {
  added: number | null;
  deleted: number | null;
  path: string;
};

// `git diff --numstat -z --no-renames` は行を NUL で区切り、名前を引用しない。-z なしだと非 ASCII の名前が "…" で引用され、
// 前方一致をすり抜けるので、ワークフローは -z で渡す
function parseNumstat(numstat: string): NumstatRow[] {
  return numstat
    .split(numstat.includes("\0") ? "\0" : "\n")
    .filter((l) => l.trim() !== "")
    .map((l) => {
      const [a = "", d = "", ...rest] = l.split("\t");
      // 2進のファイルは "-" になる
      return {
        added: a === "-" ? null : Number(a),
        deleted: d === "-" ? null : Number(d),
        path: rest.join("\t"),
      };
    });
}

export function countedLines(numstat: string): number {
  return parseNumstat(numstat)
    .filter(
      (r) => r.added !== null && r.deleted !== null && !TEST_FILE.test(r.path),
    )
    .reduce((sum, r) => sum + (r.added ?? 0) + (r.deleted ?? 0), 0);
}

export type CheckResult = { ok: boolean; reasons: string[]; ui: boolean };

export function checkDiff(
  numstat: string,
  opts: { tddGuard: boolean },
): CheckResult {
  const rows = parseNumstat(numstat);
  const paths = rows.map((r) => r.path);
  const reasons: string[] = [];
  // 2進のファイルは行数の上限に数えられず、レビューの AI も中身を読めないので人に回す
  const binaries = rows
    .filter((r) => r.added === null || r.deleted === null)
    .map((r) => r.path);
  if (binaries.length > 0)
    reasons.push(`2進のファイルは中身を確かめられない: ${binaries.join(", ")}`);
  const quoted = paths.filter((p) => p.startsWith('"'));
  if (quoted.length > 0)
    reasons.push(`引用されたパスは中身を確かめられない: ${quoted.join(", ")}`);
  const protectedHits = touchesProtected(paths);
  if (protectedHits.length > 0)
    reasons.push(`仕組みのファイルに触れている: ${protectedHits.join(", ")}`);
  const lines = countedLines(numstat);
  if (lines > MAX_DIFF_LINES)
    reasons.push(
      `差分が ${lines} 行で、上限の ${MAX_DIFF_LINES} 行を超えている`,
    );
  if (opts.tddGuard && touchesTddDirs(paths)) {
    reasons.push(
      "TDD の強制（Probity）が動いていないので、lib/ app/ components/ hooks/ の変更は人に回す",
    );
  }
  return { ok: reasons.length === 0, reasons, ui: touchesUi(paths) };
}

function main(): void {
  const result = checkDiff(readFileSync(0, "utf8"), {
    tddGuard: process.argv.includes("--tdd-guard"),
  });
  const out = process.env.GITHUB_OUTPUT;
  if (out !== undefined && out !== "")
    appendFileSync(out, `ui=${String(result.ui)}\n`);
  if (!result.ok) {
    process.stdout.write(`${result.reasons.join("\n")}\n`);
    process.exitCode = 1;
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
