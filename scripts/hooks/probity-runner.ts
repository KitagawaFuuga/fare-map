// 自動修正のジョブ（AUTOMATION_HOOKS_HOME があるとき）だけ使う、Probity の前に挟む包み。
// Probity はサンドボックスの外で、書き換えの対象のファイルを読んで判定役の AI に渡し、その答えは修正役に返る。
// 対象がシンボリックリンク越しにリポジトリの外（トークンのファイルなど）を指していると、中身が修正役に漏れうるので、
// Probity に渡す前に止める。Probity が起動できないときも止める（フックの異常終了は書き換えを通してしまうため）。
// トークンはこのファイルの置き場所（$RUNNER_TEMP/hooks-home）から読み、Probity のプロセスにだけ渡す。
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function targetPath(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.tool_input)) return null;
  const { file_path: f, notebook_path: n } = payload.tool_input;
  if (typeof f === "string") return f;
  if (typeof n === "string") return n;
  return null;
}

function inside(base: string, abs: string): string | null {
  const rel = path.relative(base, abs);
  return rel === "" || rel.startsWith("..") || path.isAbsolute(rel)
    ? null
    : rel;
}

// リポジトリから対象までの道（各段の絶対パス）。リポジトリの外なら null
function chain(root: string, target: string): string[] | null {
  const given = path.resolve(root);
  const real = realpathSync(given);
  const abs = path.resolve(given, target);
  // 対象はリポジトリの書き方（実パスかどうか）のどちらで渡ってきてもよい
  const base = inside(given, abs) !== null ? given : real;
  const rel = inside(base, abs);
  if (rel === null) return null;
  let cur = base;
  return rel.split(path.sep).map((seg) => (cur = path.join(cur, seg)));
}

// 止める理由を返す。通すなら null
export function checkTarget(root: string, target: string): string | null {
  const steps = chain(root, target);
  if (steps === null) return `${target} はリポジトリの外を指している`;
  for (const cur of steps) {
    try {
      if (lstatSync(cur).isSymbolicLink())
        return `${target} はシンボリックリンクを通っている（${cur}）`;
    } catch {
      // ここから先はまだ無い（新しいファイル）
      return null;
    }
  }
  return null;
}

// 道の各段の正体（デバイスと inode と種類）。確認のあとで差し替えられていないかを、Probity の後に比べる
export function chainSnapshot(root: string, target: string): string {
  const steps = chain(root, target);
  if (steps === null) return "outside";
  const parts: string[] = [];
  for (const cur of steps) {
    try {
      const s = lstatSync(cur, { bigint: true });
      parts.push(
        `${String(s.dev)}:${String(s.ino)}:${s.isSymbolicLink() ? "l" : s.isDirectory() ? "d" : "f"}`,
      );
    } catch {
      parts.push("-");
      break;
    }
  }
  return parts.join("/");
}

function deny(reason: string): void {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Probity の前の確認: ${reason}`,
      },
    }),
  );
}

async function main(): Promise<void> {
  const home = process.env.AUTOMATION_HOOKS_HOME ?? "";
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const input = Buffer.concat(chunks);
  let payload: unknown;
  try {
    payload = JSON.parse(input.toString("utf8"));
  } catch {
    deny("フックの入力を読めない");
    return;
  }
  // 基準はジョブが決めたリポジトリの場所。入力の cwd は修正役の cd で動くので使わない
  const root = process.env.CLAUDE_PROJECT_DIR ?? "";
  const target = targetPath(payload);
  if (root === "" || target === null) {
    deny("リポジトリの場所か対象のパスが無い");
    return;
  }
  if (realpathSync(root) !== path.resolve(root)) {
    deny("リポジトリの場所がシンボリックリンクを通っている");
    return;
  }
  // Probity は相対パスを入力の cwd で解く。cwd がリポジトリでない・対象が相対なら、ここでの確認と食い違うので止める
  const cwd = isRecord(payload) ? payload.cwd : undefined;
  if (
    typeof cwd !== "string" ||
    path.resolve(cwd) !== path.resolve(root) ||
    !path.isAbsolute(target)
  ) {
    deny("作業ディレクトリがリポジトリでないか、対象が相対パス");
    return;
  }
  const reason = checkTarget(root, target);
  if (reason !== null) {
    deny(reason);
    return;
  }
  const before = chainSnapshot(root, target);
  const r = spawnSync(
    process.execPath,
    [
      path.join(home, "node_modules/@nizos/probity/dist/bin.js"),
      "--agent",
      "claude-code",
      "--config",
      path.join(home, "probity.config.mjs"),
      "--debug",
      path.join(home, "probity.jsonl"),
    ],
    {
      input,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env,
        CLAUDE_CODE_OAUTH_TOKEN: readFileSync(
          path.join(home, "token"),
          "utf8",
        ).trim(),
        // 設定ファイルを変換した結果を tmp に置かせない（置いたものは次に読まれ、サンドボックスの外で動く）
        JITI_FS_CACHE: "false",
      },
    },
  );
  if (r.error !== undefined || r.status !== 0) {
    deny(`Probity が異常終了した（${String(r.status)}）`);
    return;
  }
  // 確認のあと、Probity が読むまでのあいだに道が差し替えられていたら、Probity の答え（読んだ中身を含みうる）を返さない
  if (
    checkTarget(root, target) !== null ||
    chainSnapshot(root, target) !== before
  ) {
    deny("確認のあとで対象までの道が変わった");
    return;
  }
  process.stdout.write(r.stdout);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((e: unknown) => {
    deny(`包みの失敗: ${e instanceof Error ? e.message : String(e)}`);
  });
}
