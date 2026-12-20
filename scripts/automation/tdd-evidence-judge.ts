// tdd-evidence の「判断する部分」。変更ファイルの分類・赤と緑の結果の判定・要約の組み立てだけを行い、
// git・子プロセス・ファイルは使わない（実行する部分は tdd-evidence.ts）。
// CI は base の版のこのファイルと tdd-evidence.ts を同じフォルダへ写して動かすので、
// Node の組み込みだけを import する。型は消せる構文（enum・namespace・パラメータプロパティ無し）だけ使う。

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

export type Restore = { restore: string[]; remove: string[] };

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
