// 自動修正の PR が「変えたテストは、直す前のコードで落ち、直した後のコードで通る」ことを確かめる
// （docs/superpowers/specs/2026-12-14-tdd-evidence-design.md）。
// CI が base の版のこの1ファイルだけを $RUNNER_TEMP に写して `node --no-warnings` で動かすので、
// Node の組み込みだけを import する。型は消せる構文（enum・namespace・パラメータプロパティ無し）だけ使う。
// 使い捨てのランナーで動く前提で、終わっても作業ツリーは元に戻さない。
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { appendFileSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export type Change = { status: "A" | "M" | "D"; path: string };

// アプリの挙動を変えるファイルが入るディレクトリ。ほかにルート直下の .ts .tsx .js .mjs も実装に数える
export const IMPL_DIRS: readonly string[] = [
  "lib",
  "app",
  "components",
  "hooks",
  "data",
  "public",
];

const UNIT_RE = /(^|\/)__tests__\/.*\.test\.ts$/;
const E2E_RE = /^e2e\/.*\.spec\.ts$/;
const ROOT_CODE_RE = /^[^/]+\.(?:ts|tsx|js|mjs)$/;

// `git diff --name-status -z --no-renames` の出力（`A\0path\0M\0path\0…`）を割る
export function parseNameStatus(z: string): Change[] {
  const parts = z.split("\0");
  if (parts[parts.length - 1] === "") parts.pop();
  if (parts.length % 2 !== 0)
    throw new Error("name-status の出力が組になっていない");
  const changes: Change[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const status = parts[i];
    const file = parts[i + 1];
    if (status === undefined || file === undefined)
      throw new Error("name-status の出力が組になっていない");
    if (status !== "A" && status !== "M" && status !== "D")
      throw new Error(`扱えない変更の種類: ${status} ${file}`);
    changes.push({ status, path: file });
  }
  return changes;
}

// テストと補助ファイル（__tests__/ や e2e/ の下）は実装に数えない
export function isImpl(file: string): boolean {
  if (file.split("/").includes("__tests__")) return false;
  if (IMPL_DIRS.some((d) => file.startsWith(`${d}/`))) return true;
  return ROOT_CODE_RE.test(file);
}

// unit・e2e は流すテスト（A か M）だけ。消したテスト（D）は流せない
export type Classified = { unit: string[]; e2e: string[]; impl: Change[] };

export function classify(changes: Change[]): Classified {
  const out: Classified = { unit: [], e2e: [], impl: [] };
  for (const c of changes) {
    if (isImpl(c.path)) out.impl.push(c);
    if (c.status === "D") continue;
    if (UNIT_RE.test(c.path)) out.unit.push(c.path);
    else if (E2E_RE.test(c.path)) out.e2e.push(c.path);
  }
  return out;
}

type Restore = { restore: string[]; remove: string[] };

// base の木にする: M・D は base から戻し、A（base には無い）は消す
export function toBase(changes: Change[]): Restore {
  return {
    restore: changes.filter((c) => c.status !== "A").map((c) => c.path),
    remove: changes.filter((c) => c.status === "A").map((c) => c.path),
  };
}

// head の木にする: A・M は HEAD から戻し、D（head には無い）は消す
export function toHead(changes: Change[]): Restore {
  return {
    restore: changes.filter((c) => c.status !== "D").map((c) => c.path),
    remove: changes.filter((c) => c.status === "D").map((c) => c.path),
  };
}

export type Outcome = "pass" | "fail" | "timeout" | "error";

const STRENGTH: readonly Outcome[] = ["pass", "fail", "timeout", "error"];

// 強い順に error > timeout > fail > pass。空なら pass
export function combine(outcomes: Outcome[]): Outcome {
  let worst = 0;
  for (const o of outcomes) worst = Math.max(worst, STRENGTH.indexOf(o));
  return STRENGTH[worst] ?? "pass";
}

export function outcomeOf(r: {
  status: number | null;
  error?: { code?: string };
}): Outcome {
  if (r.error?.code === "ETIMEDOUT") return "timeout";
  if (r.status === null || r.error !== undefined) return "error";
  return r.status === 0 ? "pass" : "fail";
}

export type RedOutcome = Outcome | "build-failed";
export type Verdict = { ok: boolean; reason: string };

export function judge(
  c: Classified,
  green: Outcome | null,
  red: RedOutcome | null,
): Verdict {
  if (c.impl.length === 0)
    return {
      ok: true,
      reason:
        "アプリの挙動を変えるファイルの変更が無いので、確かめることは無い",
    };
  if (c.unit.length === 0 && c.e2e.length === 0)
    return {
      ok: false,
      reason:
        "実装を変えているのに、テスト（__tests__/ の *.test.ts、e2e/ の *.spec.ts）が変わっていない",
    };
  if (green === "error")
    return { ok: false, reason: "直した後のコードで、テストを起動できない" };
  if (green === "timeout")
    return {
      ok: false,
      reason: "直した後のコードで、テストが時間内に終わらない",
    };
  if (green === "fail")
    return {
      ok: false,
      reason: "直した後のコードで、変えたテストが通らない",
    };
  if (red === "build-failed")
    return { ok: false, reason: "直す前のコードがビルドできない" };
  if (red === "error")
    return { ok: false, reason: "直す前のコードで、テストを起動できない" };
  if (red === "timeout")
    return {
      ok: false,
      reason: "直す前のコードで、テストが時間内に終わらない",
    };
  if (red === "pass")
    return {
      ok: false,
      reason: "変えたテストが、直す前のコードでも通る（変更を捕まえていない）",
    };
  if (green === "pass" && red === "fail")
    return {
      ok: true,
      reason: "変えたテストが、直す前のコードで落ち、直した後のコードで通る",
    };
  // 緑か赤を流していない（表のどの行にも当たらない）。通さない
  return { ok: false, reason: "赤→緑の確認が最後まで終わっていない" };
}

const OUTCOME_LABEL: Record<RedOutcome, string> = {
  pass: "通った",
  fail: "落ちた",
  timeout: "時間内に終わらなかった",
  error: "テストを起動できなかった",
  "build-failed": "ビルドできなかった",
};

// Markdown の表と本文に入れるパスのエスケープ
// バックスラッシュを最初に逃がさないと、後から足した \ まで二重に扱われる
const escapeCell = (s: string) =>
  s
    .replace(/\\/g, () => "\\\\")
    .replace(/\|/g, () => "\\|")
    .replace(/`/g, () => "\\`")
    .replace(/&/g, () => "&amp;")
    .replace(/</g, () => "&lt;")
    .replace(/>/g, () => "&gt;")
    .replace(/[\r\n]/g, () => " ");

export function renderSummary(
  c: Classified,
  green: Outcome | null,
  red: RedOutcome | null,
  v: Verdict,
): string {
  const label = (o: RedOutcome | null) =>
    o === null ? "流していない" : OUTCOME_LABEL[o];
  const rows = [
    ...c.unit.map((p) => `| ${escapeCell(p)} | 単体 |`),
    ...c.e2e.map((p) => `| ${escapeCell(p)} | 画面 |`),
  ];
  return [
    "### 赤→緑の確認",
    "",
    `判定: ${v.ok ? "OK" : "NG"}`,
    `理由: ${v.reason}`,
    "",
    "| テスト | 種類 |",
    "|---|---|",
    ...rows,
    "",
    `赤（直す前）: ${label(red)}`,
    `緑（直した後）: ${label(green)}`,
    "",
  ].join("\n");
}

// ---- ここから下は CLI（git と子プロセスを使う） ----

const GIT_FLAGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "--literal-pathspecs",
];
const PORT = 3100;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MIN = 60_000;
// 上限（分）
const UNIT_LIMIT = 4;
const BUILD_LIMIT = 6;
const E2E_LIMIT = 8;
const SERVER_WAIT_MS = 60_000;

function git(args: string[]): string {
  const r = spawnSync("git", [...GIT_FLAGS, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    shell: false,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error !== undefined) throw r.error;
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")} が ${String(r.status)} で終わった`);
  return r.stdout;
}

function resultOf(r: SpawnSyncReturns<Buffer>): Outcome {
  const code: unknown =
    r.error !== undefined && "code" in r.error ? r.error.code : undefined;
  return outcomeOf({
    status: r.status,
    error:
      r.error === undefined
        ? undefined
        : { code: typeof code === "string" ? code : undefined },
  });
}

// node で CLI の JS を直接起動する（shell を通さない。どの OS でも同じ）
function runNode(
  args: string[],
  limitMs: number,
  env: Record<string, string> = {},
): Outcome {
  const r = spawnSync(process.execPath, args, {
    stdio: "inherit",
    shell: false,
    timeout: limitMs,
    killSignal: "SIGKILL",
    env: { ...process.env, ...env },
  });
  return resultOf(r);
}

const bin = (...p: string[]) => path.resolve("node_modules", ...p);
const VITEST = () => bin("vitest", "vitest.mjs");
const PLAYWRIGHT = () => bin("@playwright", "test", "cli.js");
const NEXT = () => bin("next", "dist", "bin", "next");

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Playwright の位置引数は正規表現で、相対パスでなく絶対パスに当てられる。
// そのため相対パスのまま ^…$ で包むと何にも当たらない。絶対パスにして完全一致にする
// （Windows は Playwright が \ を / にした形でも当てるので、/ に揃える）
export function playwrightFilter(file: string, root: string): string {
  const abs = path.resolve(root, file).split(path.sep).join("/");
  return `^${escapeRe(abs)}$`;
}

export type Phase = "green" | "red";

// 赤では「テストが見つからない」を失敗にしない。base の設定（vitest.config.ts など）が
// 変えたテストを拾わないだけで終了コード 1 になり、赤に数えてしまうのを防ぐ（見つからなければ pass → NG）
export function vitestArgs(files: string[], phase: Phase): string[] {
  return ["run", ...files, ...(phase === "red" ? ["--passWithNoTests"] : [])];
}

export function playwrightArgs(
  files: string[],
  root: string,
  phase: Phase,
): string[] {
  return [
    "test",
    ...files.map((f) => playwrightFilter(f, root)),
    "--project",
    "chromium",
    "--project",
    "mobile-chrome",
    ...(phase === "red" ? ["--pass-with-no-tests"] : []),
  ];
}

function runUnit(files: string[], phase: Phase): Outcome {
  return runNode([VITEST(), ...vitestArgs(files, phase)], UNIT_LIMIT * MIN);
}

function build(): Outcome {
  const start = Date.now();
  const copied = runNode(
    [path.resolve("scripts", "copy-maplibre-worker.mjs")],
    BUILD_LIMIT * MIN,
  );
  if (copied !== "pass") return copied;
  const left = Math.max(BUILD_LIMIT * MIN - (Date.now() - start), 1000);
  return runNode([NEXT(), "build"], left);
}

async function waitForServer(
  exited: () => boolean,
  limitMs: number,
): Promise<boolean> {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline && !exited()) {
    try {
      await fetch(ORIGIN, { signal: AbortSignal.timeout(2000) });
      return true;
    } catch {
      await sleep(500);
    }
  }
  return false;
}

// 本番ビルドのサーバーを起こして画面のテストを流す。
// playwright.config.ts の webServer は使わない（毎回ビルドし直し、赤で head のテストまで型検査されるため）
async function runE2e(files: string[], phase: Phase): Promise<Outcome> {
  let exited = false;
  const server = spawn(
    process.execPath,
    [NEXT(), "start", "-p", String(PORT)],
    {
      stdio: "inherit",
      shell: false,
      env: { ...process.env, RATE_LIMIT_CAPACITY: "1000" },
    },
  );
  server.on("exit", () => {
    exited = true;
  });
  server.on("error", () => {
    exited = true;
  });
  try {
    if (!(await waitForServer(() => exited, SERVER_WAIT_MS))) return "error";
    return runNode(
      [PLAYWRIGHT(), ...playwrightArgs(files, process.cwd(), phase)],
      E2E_LIMIT * MIN,
      { E2E_BASE_URL: ORIGIN },
    );
  } finally {
    server.kill();
  }
}

// 緑でビルドが落ちたら、テストを起動できなかったことにする
function buildOutcome(o: Outcome): Outcome {
  return o === "pass" || o === "timeout" ? o : "error";
}

async function runTests(c: Classified, phase: Phase): Promise<Outcome> {
  const outcomes: Outcome[] = [];
  if (c.unit.length > 0) outcomes.push(runUnit(c.unit, phase));
  if (c.e2e.length > 0) {
    // 赤のビルドは呼び出し側で base の木に対して済ませてある
    const built = phase === "green" ? buildOutcome(build()) : "pass";
    outcomes.push(built === "pass" ? await runE2e(c.e2e, phase) : built);
  }
  return combine(outcomes);
}

const CHUNK = 50;

function applyTree(r: Restore, from: string): void {
  for (let i = 0; i < r.restore.length; i += CHUNK) {
    git(["checkout", from, "--", ...r.restore.slice(i, i + CHUNK)]);
  }
  for (const f of r.remove) {
    const abs = path.resolve(f);
    if (!abs.startsWith(`${process.cwd()}${path.sep}`))
      throw new Error(`作業ツリーの外のパスは消さない: ${f}`);
    rmSync(abs, { force: true });
  }
}

function changesSince(base: string): Change[] {
  return parseNameStatus(
    git(["diff", "--name-status", "-z", "--no-renames", `${base}...HEAD`]),
  );
}

function plan(base: string): void {
  const c = classify(changesSince(base));
  const lines = [
    `skip=${String(c.impl.length === 0)}`,
    `e2e=${String(c.e2e.length > 0)}`,
  ];
  const out = process.env.GITHUB_OUTPUT;
  if (out !== undefined && out !== "")
    appendFileSync(out, `${lines.join("\n")}\n`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function run(base: string): Promise<void> {
  const changes = changesSince(base);
  const c = classify(changes);
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();

  let green: Outcome | null = null;
  let red: RedOutcome | null = null;
  const hasTests = c.unit.length > 0 || c.e2e.length > 0;
  if (c.impl.length > 0 && hasTests) {
    green = await runTests(c, "green");
    if (green === "pass") {
      if (c.e2e.length > 0) {
        // ビルドだけは全部の変更を base に戻した木で行う（head のテストが base の実装を import して型エラーになるのを避ける）
        applyTree(toBase(changes), mergeBase);
        if (build() !== "pass") {
          red = "build-failed";
        } else {
          applyTree(toHead(changes.filter((ch) => !isImpl(ch.path))), "HEAD");
          red = await runTests(c, "red");
        }
      } else {
        applyTree(toBase(c.impl), mergeBase);
        red = await runTests(c, "red");
      }
    }
  }

  const v = judge(c, green, red);
  const md = renderSummary(c, green, red, v);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary !== undefined && summary !== "") {
    appendFileSync(summary, md);
    process.stdout.write(`${v.ok ? "OK" : "NG"}: ${v.reason}\n`);
  } else {
    process.stdout.write(md);
  }
  process.exitCode = v.ok ? 0 : 1;
}

async function main(): Promise<void> {
  const [cmd, base] = process.argv.slice(2);
  if ((cmd !== "plan" && cmd !== "run") || base === undefined || base === "") {
    process.stderr.write("使い方: tdd-evidence.ts plan|run <base>\n");
    process.exitCode = 2;
    return;
  }
  if (cmd === "plan") plan(base);
  else await run(base);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  });
}
