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

// 止める理由を返す。通すなら null
export function checkTarget(root: string, target: string): string | null {
  const given = path.resolve(root);
  const real = realpathSync(given);
  const abs = path.resolve(given, target);
  // 対象はリポジトリの書き方（実パスかどうか）のどちらで渡ってきてもよい
  const base = inside(given, abs) !== null ? given : real;
  const rel = inside(base, abs);
  if (rel === null) return `${target} はリポジトリの外を指している`;
  let cur = base;
  for (const seg of rel.split(path.sep)) {
    cur = path.join(cur, seg);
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
  const root = isRecord(payload) ? payload.cwd : undefined;
  const target = targetPath(payload);
  if (typeof root !== "string" || target === null) {
    deny("作業ディレクトリか対象のパスが無い");
    return;
  }
  const reason = checkTarget(root, target);
  if (reason !== null) {
    deny(reason);
    return;
  }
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
