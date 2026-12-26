// Dependabot の PR で package-lock.json のどこが変わったかを調べ、信用できない形の項目を問題として挙げる。
// lockfile の中身は PR の作者（＝外部）が書けるので、名前・版・取得先は形を確かめてから使う。
export type LockEntry = {
  path: string;
  name: string;
  version: string;
  resolved: string;
  integrity: string;
  hasInstallScript: boolean;
  dev: boolean;
  optional: boolean;
};
export type Change = {
  path: string;
  name: string;
  from: LockEntry | null;
  to: LockEntry;
};

export const NAME_RE = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
export const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
export const ACTION_REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
export const SHA_RE = /^[0-9a-f]{40}$/;

const REGISTRY_PREFIX = "https://registry.npmjs.org/";
const NM = "node_modules/";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// 問題文に外部の文字列を入れるときは、長さを切って引用符付きにする
function show(v: unknown): string {
  return JSON.stringify(String(v).slice(0, 80));
}

function packagesOf(
  lock: unknown,
  label: string,
): { packages: Record<string, unknown> } | { problem: string } {
  if (!isRecord(lock)) return { problem: `${label}: lockfile が読めない` };
  if (lock.lockfileVersion !== 3) {
    return { problem: `${label}: lockfileVersion が 3 ではない` };
  }
  if (!isRecord(lock.packages)) {
    return { problem: `${label}: packages が無い` };
  }
  return { packages: lock.packages };
}

function nameOf(path: string): string {
  const i = path.lastIndexOf(NM);
  return i === -1 ? path : path.slice(i + NM.length);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function toEntry(path: string, raw: Record<string, unknown>): LockEntry {
  return {
    path,
    name: nameOf(path),
    version: str(raw.version),
    resolved: str(raw.resolved),
    integrity: str(raw.integrity),
    hasInstallScript: raw.hasInstallScript === true,
    dev: raw.dev === true,
    optional: raw.optional === true,
  };
}

function entryProblems(raw: Record<string, unknown>, e: LockEntry): string[] {
  const who = `${show(e.name)} (${show(e.path)})`;
  const out: string[] = [];
  if (!NAME_RE.test(e.name)) out.push(`${who}: name の形が不正`);
  if (!SEMVER_RE.test(e.version)) {
    out.push(`${who}: version の形が不正 ${show(e.version)}`);
  }
  if (raw.link === true) out.push(`${who}: link は許可しない`);
  if (e.resolved.startsWith("git+") || e.resolved.startsWith("file:")) {
    out.push(`${who}: resolved が git+ か file: ${show(e.resolved)}`);
  } else if (!e.resolved.startsWith(REGISTRY_PREFIX)) {
    out.push(
      `${who}: resolved が ${REGISTRY_PREFIX} で始まらない ${show(e.resolved)}`,
    );
  }
  if (e.integrity === "") out.push(`${who}: integrity が無い`);
  return out;
}

export function changedPackages(
  baseLock: unknown,
  headLock: unknown,
): { changes: Change[]; problems: string[] } {
  const base = packagesOf(baseLock, "base");
  const head = packagesOf(headLock, "head");
  if ("problem" in base) return { changes: [], problems: [base.problem] };
  if ("problem" in head) return { changes: [], problems: [head.problem] };

  const changes: Change[] = [];
  const problems: string[] = [];
  for (const [path, raw] of Object.entries(head.packages)) {
    if (path === "") continue;
    if (!isRecord(raw)) {
      problems.push(`${show(path)}: 項目がオブジェクトでない`);
      continue;
    }
    const to = toEntry(path, raw);
    const baseRaw = base.packages[path];
    const from = isRecord(baseRaw) ? toEntry(path, baseRaw) : null;
    if (
      from !== null &&
      from.version === to.version &&
      from.resolved === to.resolved &&
      from.integrity === to.integrity
    ) {
      continue;
    }
    changes.push({ path, name: to.name, from, to });
    problems.push(...entryProblems(raw, to));
  }
  return { changes, problems };
}

export function bumpKind(
  from: string,
  to: string,
): "major" | "minor" | "patch" | "other" {
  if (!SEMVER_RE.test(from) || !SEMVER_RE.test(to)) return "other";
  // プレリリースが絡むものは判断しない
  if (from.includes("-") || to.includes("-")) return "other";
  const f = from.split("+")[0]?.split(".").map(Number) ?? [];
  const t = to.split("+")[0]?.split(".").map(Number) ?? [];
  // 下げる向きは大きさを判断しない
  for (let i = 0; i < 3; i++) {
    if ((t[i] ?? 0) > (f[i] ?? 0)) break;
    if ((t[i] ?? 0) < (f[i] ?? 0)) return "other";
  }
  if (f[0] !== t[0]) return "major";
  if (f[1] !== t[1]) return "minor";
  if (f[2] !== t[2]) return "patch";
  return "other";
}
