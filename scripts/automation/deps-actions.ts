// Dependabot が GitHub Actions を更新した PR 用の部品。workflow の uses の SHA の差分を取り、
// 新しい SHA が上流の既定のブランチからたどれるか・何日前かを確かめる。
// workflow の中身も上流の API の応答も外部の入力なので、形を確かめてから使い、
// 失敗は throw せず { error } で返す（fail closed）。
import { ACTION_REPO_RE, SHA_RE } from "./deps-lockfile.ts";

export type ActionChange = {
  repo: string;
  fromSha: string | null;
  toSha: string;
};
export type ActionCheck =
  { reachable: boolean; ageDays: number } | { error: string };

const USES_LINE_RE = /^\s*(?:-\s+)?uses\s*:(.*)$/;
// USES_LINE_RE で読めない形（フロー形式・引用符つきキー）の見張り。見つけたら人に回す
const USES_TRIPWIRE_RE = /\buses["']?\s*:/;
const COMMENT_LINE_RE = /^[ \t]*#/;
const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DAY_MS = 86_400_000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function show(s: string): string {
  return JSON.stringify(s.slice(0, 80));
}

// uses: の値部分を取り出す。引用符つき・末尾コメントつきを読み、読めなければ null
function parseValue(raw: string): string | null {
  const s = raw.trim();
  const quoted = /^(?:'([^']*)'|"([^"]*)")\s*(?:#.*)?$/.exec(s);
  if (quoted) return quoted[1] ?? quoted[2] ?? null;
  const v = s.replace(/(^|\s)#.*$/, "").trim();
  if (v === "" || /[\s'"]/.test(v)) return null;
  return v;
}

type Parsed = { shas: Map<string, Set<string>>; problems: string[] };

function scan(files: Record<string, string>): Parsed {
  const shas = new Map<string, Set<string>>();
  const problems: string[] = [];
  for (const [path, text] of Object.entries(files)) {
    // YAML は CR だけも改行として扱う
    for (const [i, line] of text.split(/\r\n|\r|\n/).entries()) {
      const m = USES_LINE_RE.exec(line);
      if (!m) {
        // 全行コメントはキーを持てないので見張らない。YAML の空白は空白とタブだけ
        if (!COMMENT_LINE_RE.test(line) && USES_TRIPWIRE_RE.test(line))
          problems.push(
            `${path.slice(0, 80)}:${i + 1}: 読めない形の uses: ${show(line.trim())}`,
          );
        continue;
      }
      const where = `${path.slice(0, 80)}:${i + 1}`;
      const rawValue = m[1] ?? "";
      const value = parseValue(rawValue);
      if (value === null) {
        problems.push(
          `${where}: uses の値を読めない: ${show(rawValue.trim())}`,
        );
        continue;
      }
      if (value.startsWith("./")) continue;
      if (value.startsWith("docker://")) {
        problems.push(`${where}: docker:// の uses: ${show(value)}`);
        continue;
      }
      const at = value.indexOf("@");
      const target = at < 0 ? value : value.slice(0, at);
      const ref = at < 0 ? "" : value.slice(at + 1);
      const repo = target.split("/").slice(0, 2).join("/");
      if (!ACTION_REPO_RE.test(repo)) {
        problems.push(`${where}: repo の形が不正: ${show(value)}`);
        continue;
      }
      if (!SHA_RE.test(ref)) {
        problems.push(`${where}: ハッシュで固定していない: ${show(value)}`);
        continue;
      }
      let set = shas.get(repo);
      if (!set) shas.set(repo, (set = new Set()));
      set.add(ref);
    }
  }
  return { shas, problems };
}

export function changedActions(
  baseFiles: Record<string, string>,
  headFiles: Record<string, string>,
): { changes: ActionChange[]; problems: string[] } {
  const base = scan(baseFiles);
  const head = scan(headFiles);
  const changes: ActionChange[] = [];
  for (const [repo, headShas] of head.shas) {
    const baseShas = base.shas.get(repo) ?? new Set<string>();
    // base に無い・1つに定まらないときは null（deps-verdict が「前の版がある」で不合格にする）
    const fromSha = baseShas.size === 1 ? ([...baseShas][0] ?? null) : null;
    for (const toSha of headShas) {
      if (!baseShas.has(toSha)) changes.push({ repo, fromSha, toSha });
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  changes.sort((a, b) => cmp(a.repo, b.repo) || cmp(a.toSha, b.toSha));
  return { changes, problems: head.problems };
}

async function call(
  gh: (path: string) => Promise<unknown>,
  path: string,
): Promise<{ json: Record<string, unknown> } | { error: string }> {
  try {
    const json = await gh(path);
    if (!isRecord(json)) return { error: `${path}: 応答がオブジェクトでない` };
    return { json };
  } catch (e) {
    return { error: `${path}: gh が失敗した: ${message(e).slice(0, 80)}` };
  }
}

export async function checkActionCommit(
  c: ActionChange,
  gh: (path: string) => Promise<unknown>,
  now: Date,
): Promise<ActionCheck> {
  if (!ACTION_REPO_RE.test(c.repo))
    return { error: `repo の形が不正: ${show(c.repo)}` };
  if (!SHA_RE.test(c.toSha))
    return { error: `SHA の形が不正: ${show(c.toSha)}` };

  const repoRes = await call(gh, `repos/${c.repo}`);
  if ("error" in repoRes) return repoRes;
  const branch = repoRes.json.default_branch;
  if (typeof branch !== "string" || !BRANCH_RE.test(branch))
    return { error: `${c.repo}: default_branch が不正` };

  const cmpRes = await call(
    gh,
    `repos/${c.repo}/compare/${c.toSha}...${encodeURIComponent(branch)}`,
  );
  if ("error" in cmpRes) return cmpRes;
  const status = cmpRes.json.status;
  let reachable: boolean;
  if (status === "ahead" || status === "identical") reachable = true;
  else if (status === "behind" || status === "diverged") reachable = false;
  else return { error: `${c.repo}: compare の status が不明` };

  const commitRes = await call(gh, `repos/${c.repo}/commits/${c.toSha}`);
  if ("error" in commitRes) return commitRes;
  const commit = commitRes.json.commit;
  const committer = isRecord(commit) ? commit.committer : undefined;
  const dateStr = isRecord(committer) ? committer.date : undefined;
  if (typeof dateStr !== "string")
    return { error: `${c.repo}: commit の日付が無い` };
  // Date の緩いパースに頼らず、ISO 8601 の形だけを通す
  if (!ISO_DATE_RE.test(dateStr))
    return { error: `${c.repo}: commit の日付が不正` };
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime()))
    return { error: `${c.repo}: commit の日付が不正` };
  if (date.getTime() > now.getTime())
    return { error: `${c.repo}: commit の日付が未来` };

  return {
    reachable,
    ageDays: Math.floor((now.getTime() - date.getTime()) / DAY_MS),
  };
}
