// npm の bulk advisory API に、更新後の版の既知の脆弱性を問い合わせる。npm コマンドは使わない。
// 応答は外部の入力なので、形を確かめてから使い、失敗は throw せず { error } で返す（fail closed）。
import { NAME_RE, SEMVER_RE } from "./deps-lockfile.ts";

export type Pkg = { name: string; version: string };
export type HighAdvisories = { name: string; version: string; ids: string[] };

const ENDPOINT = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";
const SEVERITIES = new Set(["low", "moderate", "high", "critical"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// advisory の配列から high・critical の id を集める。形が崩れていれば error
function highIds(list: unknown, name: string): string[] | { error: string } {
  if (!Array.isArray(list)) return { error: `${name}: advisory が配列でない` };
  const ids: string[] = [];
  for (const a of list) {
    if (!isRecord(a))
      return { error: `${name}: advisory がオブジェクトでない` };
    const { id, severity } = a;
    if (typeof id !== "number" && typeof id !== "string")
      return { error: `${name}: advisory に id が無い` };
    if (typeof severity !== "string" || !SEVERITIES.has(severity))
      return { error: `${name}: 未知の severity` };
    if (severity === "high" || severity === "critical") ids.push(String(id));
  }
  return ids;
}

async function post(
  body: Record<string, string[]>,
  fetchFn: typeof fetch,
): Promise<{ json: Record<string, unknown> } | { error: string }> {
  try {
    const res = await fetchFn(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return { error: `advisory API が ${res.status} を返した` };
    const json: unknown = await res.json();
    if (!isRecord(json))
      return { error: "advisory API の応答がオブジェクトでない" };
    return { json };
  } catch (e) {
    return { error: `advisory API を引けない: ${message(e).slice(0, 80)}` };
  }
}

export async function highAdvisories(
  pkgs: Pkg[],
  fetchFn: typeof fetch,
): Promise<HighAdvisories[] | { error: string }> {
  for (const p of pkgs) {
    if (!NAME_RE.test(p.name))
      return {
        error: `パッケージ名の形が不正: ${JSON.stringify(p.name.slice(0, 80))}`,
      };
    if (!SEMVER_RE.test(p.version))
      return {
        error: `${p.name} の版の形が不正: ${JSON.stringify(p.version.slice(0, 80))}`,
      };
  }
  if (pkgs.length === 0) return [];

  // 同じ名前の版は、1つの問い合わせに2つ入れない。n 個目の版は n 番目の問い合わせへ回す
  const seen = new Map<string, number>();
  const groups: Pkg[][] = [];
  for (const p of pkgs) {
    const n = seen.get(p.name) ?? 0;
    seen.set(p.name, n + 1);
    (groups[n] ??= []).push(p);
  }

  const found = new Map<string, string[]>();
  for (const group of groups) {
    const body: Record<string, string[]> = {};
    for (const p of group) body[p.name] = [p.version];
    const res = await post(body, fetchFn);
    if ("error" in res) return res;
    const json = res.json;
    for (const key of Object.keys(json)) {
      // in は Object の組み込みの名前（constructor など）にも true を返すので使わない
      if (!Object.hasOwn(body, key))
        return { error: `要求していない名前が応答にある: ${key.slice(0, 80)}` };
    }
    for (const p of group) {
      const ids = highIds(
        Object.hasOwn(json, p.name) ? json[p.name] : [],
        p.name,
      );
      if ("error" in ids) return ids;
      found.set(`${p.name}@${p.version}`, ids);
    }
  }

  const out: HighAdvisories[] = [];
  for (const p of pkgs) {
    const ids = found.get(`${p.name}@${p.version}`) ?? [];
    if (ids.length > 0) out.push({ name: p.name, version: p.version, ids });
  }
  return out;
}
