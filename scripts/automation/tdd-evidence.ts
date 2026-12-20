// 自動修正の PR が「変えたテストは、直す前のコードで落ち、直した後のコードで通る」ことを確かめる
// （docs/superpowers/specs/2026-12-14-tdd-evidence-design.md）。
// このファイルは「実行する部分」（git・テスト・ビルドを動かす CLI）。判断する部分は tdd-evidence-judge.ts。
// CI が base の版のこの2ファイルを同じフォルダ（$RUNNER_TEMP）に写して `node --no-warnings` で動かすので、
// Node の組み込みだけを import する。型は消せる構文（enum・namespace・パラメータプロパティ無し）だけ使う。
// 使い捨てのランナーで動く前提で、終わっても作業ツリーは元に戻さない。
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { appendFileSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  classify,
  combine,
  isImpl,
  judge,
  outcomeOf,
  parseNameStatus,
  renderSummary,
  toBase,
  toHead,
  type Change,
  type Classified,
  type Outcome,
  type RedOutcome,
  type Restore,
} from "./tdd-evidence-judge.ts";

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
