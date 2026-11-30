// Claude に渡す文章を、信用できる書き込み（リポジトリ所有者と App のボット）だけで組み立てる。
// 公開リポジトリなので、他人の Issue・コメントは本文ごと渡さない。渡す文章は見えない文字と HTML を除いてから埋め込む
// （GitHub が coding agent に渡す前にしている処理と同じ考え方。claude-code-action の sanitizer と同じかそれ以上の範囲）。
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type Comment = { author: string; body: string };

// gh は App のボットを app/<slug>、REST は <slug>[bot] と書く（pick-issue.ts と同じ規則。互いに import しない決まり）
function trusted(login: string, owner: string, appSlug: string): boolean {
  return (
    login === owner || login === `app/${appSlug}` || login === `${appSlug}[bot]`
  );
}

export function trustedComments(
  comments: Comment[],
  owner: string,
  appSlug: string,
): Comment[] {
  return comments.filter((c) => trusted(c.author, owner, appSlug));
}

// ソフトハイフン、ゼロ幅、向きの制御、単語結合子など、BOM、タグ文字
const INVISIBLE = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{E0000}-\u{E007F}]/gu;

function decodeNumericEntities(text: string): string {
  return text.replace(/&#(x[0-9a-fA-F]+|\d+);/g, (whole, code: string) => {
    const n = code.startsWith("x")
      ? parseInt(code.slice(1), 16)
      : parseInt(code, 10);
    return Number.isFinite(n) && n <= 0x10ffff
      ? String.fromCodePoint(n)
      : whole;
  });
}

function sanitizeOnce(text: string): string {
  return (
    decodeNumericEntities(text)
      // 閉じていないコメントは後ろを全部隠せるので、末尾まで除く
      .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
      // 閉じタグは常に除く。開きタグは、英数字の直後なら型引数など（Array<string>）なので残す
      .replace(/<\/[A-Za-z][^<>]*>|(?<![A-Za-z0-9_])<[A-Za-z][^<>]*>/g, "")
      .replace(/!\[[^\]]*\]\(/g, "![](")
      .replace(INVISIBLE, "")
  );
}

// 1回除いたあとに新しくタグやコメントができあがる書き方（<scr<!-- -->ipt>）があるので、変わらなくなるまで繰り返す
export function sanitize(text: string): string {
  let current = text;
  for (let i = 0; i < 20; i++) {
    const next = sanitizeOnce(current);
    if (next === current) return next;
    current = next;
  }
  // 20回で収まらない入力は、山かっこごと落とす
  return current.replace(/[<>]/g, "");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function login(v: unknown): string {
  if (!isRecord(v) || typeof v.login !== "string")
    throw new Error("author.login が無い");
  return v.login;
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string") throw new Error(`${what} が文字列でない`);
  return v;
}

function array(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new Error(`${what} が配列でない`);
  return v;
}

function comments(v: unknown): Comment[] {
  if (v === undefined || v === null) return [];
  return array(v, "comments").map((c) => {
    if (!isRecord(c)) throw new Error("comment がオブジェクトでない");
    return {
      author: login(c.author),
      body: c.body === null ? "" : str(c.body, "comment.body"),
    };
  });
}

export function issueContext(
  raw: unknown,
  owner: string,
  appSlug: string,
): string {
  if (!isRecord(raw)) throw new Error("Issue の入力がオブジェクトでない");
  const title = str(raw.title, "title");
  const body = raw.body === null ? "" : str(raw.body, "body");
  const author = login(raw.author);
  if (!trusted(author, owner, appSlug))
    throw new Error(`信用できない作成者の Issue: ${author}`);
  const kept = trustedComments(comments(raw.comments), owner, appSlug);
  return [
    `# ${sanitize(title)}`,
    "",
    sanitize(body),
    ...(kept.length > 0
      ? [
          "",
          "## コメント（所有者と AI のものだけ）",
          ...kept.map((c) => `- ${c.author}: ${sanitize(c.body)}`),
        ]
      : []),
  ].join("\n");
}

export function existingList(
  raw: unknown,
  owner: string,
  appSlug: string,
): string {
  return array(raw, "issues")
    .flatMap((v) => {
      if (!isRecord(v)) throw new Error("issue がオブジェクトでない");
      if (!trusted(login(v.author), owner, appSlug)) return [];
      const num = v.number;
      if (typeof num !== "number") throw new Error("issue.number が数でない");
      const state = str(v.state, "state");
      const reason =
        typeof v.stateReason === "string" ? `: ${v.stateReason}` : "";
      return [
        `- #${String(num)} ${sanitize(str(v.title, "title"))}（${state}${reason}）`,
      ];
    })
    .join("\n");
}

const LESSON_DAYS = 30;

export function lessons(
  raw: unknown,
  owner: string,
  appSlug: string,
  now: Date,
): string {
  const since = now.getTime() - LESSON_DAYS * 24 * 60 * 60 * 1000;
  const lines = array(raw, "prs").flatMap((v) => {
    if (!isRecord(v)) throw new Error("pr がオブジェクトでない");
    const author = login(v.author);
    if (author === owner || !trusted(author, owner, appSlug)) return [];
    const labels = array(v.labels ?? [], "labels").map((l) =>
      isRecord(l) ? str(l.name, "label.name") : "",
    );
    const rejected = v.state === "CLOSED";
    const handedOver = v.state === "OPEN" && labels.includes("needs-human");
    if (!rejected && !handedOver) return [];
    const at =
      typeof v.closedAt === "string"
        ? v.closedAt
        : str(v.updatedAt, "updatedAt");
    if (Date.parse(at) < since) return [];
    const notes = trustedComments(comments(v.comments), owner, appSlug)
      .filter((c) => c.author === owner)
      .map((c) => sanitize(c.body).replace(/\s+/g, " ").trim())
      .filter((s) => s !== "");
    const num = typeof v.number === "number" ? String(v.number) : "?";
    const why = rejected ? "merge されずに閉じた" : "人に回した";
    return [
      `- #${num} ${sanitize(str(v.title, "title"))}（${why}）${notes.length > 0 ? `: ${notes.join(" / ")}` : ""}`,
    ];
  });
  return lines.length > 0 ? lines.join("\n") : "なし";
}

export function renderPrompt(
  template: string,
  values: Record<string, string>,
): string {
  // 1回の置き換えで済ませ、値の中の {{X}} は置き換えない
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key: string) => {
    const v = values[key];
    if (v === undefined)
      throw new Error(`プレースホルダ {{${key}}} の値が無い`);
    return v;
  });
}

function env(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") throw new Error(`環境変数 ${name} が無い`);
  return v;
}

function main(): void {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "render") {
    const [templatePath, ...pairs] = args;
    if (templatePath === undefined)
      throw new Error("render <template> KEY=value|KEY=@file ...");
    const values: Record<string, string> = {};
    for (const p of pairs) {
      const i = p.indexOf("=");
      if (i <= 0) throw new Error(`KEY=value の形でない: ${p}`);
      const value = p.slice(i + 1);
      values[p.slice(0, i)] = value.startsWith("@")
        ? readFileSync(value.slice(1), "utf8")
        : value;
    }
    process.stdout.write(
      renderPrompt(readFileSync(templatePath, "utf8"), values),
    );
    return;
  }
  if (cmd === "sanitize") {
    // ワークフローが集めたデータ（巡回の DATA など）も、見えない文字と HTML を除いてから渡す
    process.stdout.write(sanitize(readFileSync(0, "utf8")));
    return;
  }
  const input: unknown = JSON.parse(readFileSync(0, "utf8"));
  const owner = env("OWNER");
  const slug = env("APP_SLUG");
  if (cmd === "issue")
    process.stdout.write(`${issueContext(input, owner, slug)}\n`);
  else if (cmd === "existing")
    process.stdout.write(`${existingList(input, owner, slug)}\n`);
  else if (cmd === "lessons")
    process.stdout.write(`${lessons(input, owner, slug, new Date())}\n`);
  else
    throw new Error(
      `知らないコマンド: ${String(cmd)}（issue / existing / lessons / render）`,
    );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
