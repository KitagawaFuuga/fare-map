// 自動修正のブランチ（auto/issue-<n>）に、このリポジトリの App が出した PR があるかを数える。
// `gh pr list --head` はブランチ名だけで照合し、fork の同じ名前のブランチから出た外部の人の PR にも一致する。
// それを自分の PR と取り違えると、外部の人の PR に ready-to-merge を付けてしまうので、作成者と head のリポジトリで絞る。
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function login(v: unknown, what: string): string {
  if (!isRecord(v) || typeof v.login !== "string")
    throw new Error(`${what}.login が無い`);
  return v.login;
}

export function ownPrs(
  raw: unknown,
  owner: string,
  appSlug: string,
  branch: string,
): { open: number | null; closed: number } {
  if (!Array.isArray(raw)) throw new Error("PR の一覧が配列でない");
  let open: number | null = null;
  let closed = 0;
  for (const v of raw) {
    if (!isRecord(v)) throw new Error("PR がオブジェクトでない");
    const { number, state, headRefName } = v;
    if (
      typeof number !== "number" ||
      typeof state !== "string" ||
      typeof headRefName !== "string"
    ) {
      throw new Error("PR の形が違う");
    }
    const author = login(v.author, "author");
    const headOwner = login(v.headRepositoryOwner, "headRepositoryOwner");
    const mine =
      (author === `app/${appSlug}` || author === `${appSlug}[bot]`) &&
      headOwner === owner;
    if (!mine || headRefName !== branch) continue;
    if (state === "OPEN") open = number;
    if (state === "CLOSED") closed += 1;
  }
  return { open, closed };
}

function env(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") throw new Error(`環境変数 ${name} が無い`);
  return v;
}

function main(): void {
  // 標準入力: gh pr list --state all --head <branch> --json number,state,author,headRepositoryOwner,headRefName
  const { open, closed } = ownPrs(
    JSON.parse(readFileSync(0, "utf8")),
    env("OWNER"),
    env("APP_SLUG"),
    env("BRANCH"),
  );
  const lines = `open=${open === null ? "" : String(open)}\nclosed=${String(closed)}\n`;
  const out = process.env.GITHUB_OUTPUT;
  if (out !== undefined && out !== "") appendFileSync(out, lines);
  process.stdout.write(lines);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
