// npm の registry から、版の公開日・公開した人・署名を取って確かめる。npm コマンドは使わない。
// registry の応答は外部の入力なので、形を確かめてから使い、失敗は throw せず { error } で返す。
import { createPublicKey, verify } from "node:crypto";
import { NAME_RE } from "./deps-lockfile.ts";

export type RegistryKey = {
  keyid: string;
  key: string;
  expires: string | null;
};
export type Publisher = { name: string; trustedPublisherId: string | null };
export type VersionInfo = {
  publishedAt: Date;
  publisher: Publisher;
  signatureOk: boolean;
  hasProvenance: boolean;
  repository: string | null;
};

const REGISTRY = "https://registry.npmjs.org/";
const GITHUB_REPO_RE =
  /^(?:git\+)?(?:https|ssh|git):\/\/(?:git@)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function getJson(
  url: string,
  fetchFn: typeof fetch,
): Promise<unknown | { error: string }> {
  try {
    const res = await fetchFn(url, {
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return { error: `${url} が ${res.status} を返した` };
    return await res.json();
  } catch (e) {
    return { error: `${url} を取れない: ${message(e).slice(0, 80)}` };
  }
}

export async function fetchPackument(
  name: string,
  fetchFn: typeof fetch,
): Promise<unknown | { error: string }> {
  if (!NAME_RE.test(name))
    return {
      error: `パッケージ名の形が不正: ${JSON.stringify(name.slice(0, 80))}`,
    };
  // scope の「/」は %2f にしないと registry が引けない（NAME_RE で「/」は1つまでだが、全部置き換える）
  return getJson(REGISTRY + name.replaceAll("/", "%2f"), fetchFn);
}

export function verifySignature(
  name: string,
  version: string,
  integrity: string,
  sigs: unknown,
  keys: RegistryKey[],
  publishedAt: Date,
): boolean {
  if (!Array.isArray(sigs)) return false;
  const msg = Buffer.from(`${name}@${version}:${integrity}`);
  for (const s of sigs) {
    if (
      !isRecord(s) ||
      typeof s.keyid !== "string" ||
      typeof s.sig !== "string"
    )
      continue;
    const k = keys.find((x) => x.keyid === s.keyid);
    if (!k) continue;
    // 期限が切れた鍵は、期限より前に公開された版にしか使えない
    if (k.expires !== null) {
      const exp = Date.parse(k.expires);
      if (Number.isNaN(exp) || exp <= publishedAt.getTime()) continue;
    }
    try {
      const pub = createPublicKey({
        key: Buffer.from(k.key, "base64"),
        format: "der",
        type: "spki",
      });
      if (verify("sha256", msg, pub, Buffer.from(s.sig, "base64"))) return true;
    } catch {
      continue;
    }
  }
  return false;
}

function normalizeRepo(repository: unknown): string | null {
  if (!isRecord(repository) || typeof repository.url !== "string") return null;
  const m = GITHUB_REPO_RE.exec(repository.url);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

export function versionInfo(
  packument: unknown,
  name: string,
  version: string,
  integrity: string,
  keys: RegistryKey[],
): VersionInfo | { error: string } {
  const label = `${name}@${version}`;
  if (!isRecord(packument) || typeof packument.error === "string") {
    return { error: `${label}: packument が読めない` };
  }
  const time = isRecord(packument.time) ? packument.time[version] : undefined;
  const publishedAt = typeof time === "string" ? new Date(time) : null;
  if (!publishedAt || Number.isNaN(publishedAt.getTime())) {
    return { error: `${label}: 公開日が無い` };
  }
  const entry = isRecord(packument.versions)
    ? packument.versions[version]
    : undefined;
  if (!isRecord(entry)) return { error: `${label}: registry に版が無い` };
  const user = entry._npmUser;
  if (!isRecord(user) || typeof user.name !== "string") {
    return { error: `${label}: 公開した人（_npmUser）が無い` };
  }
  const dist = entry.dist;
  if (!isRecord(dist) || dist.integrity !== integrity) {
    return { error: `${label}: registry の integrity が lockfile と違う` };
  }
  const tp = user.trustedPublisher;
  return {
    publishedAt,
    publisher: {
      name: user.name,
      trustedPublisherId:
        isRecord(tp) && typeof tp.id === "string" ? tp.id : null,
    },
    signatureOk: verifySignature(
      name,
      version,
      integrity,
      dist.signatures,
      keys,
      publishedAt,
    ),
    hasProvenance: isRecord(dist.attestations),
    // トップレベルは最新版のもの。判定する版が名乗るリポジトリを使う
    repository: normalizeRepo(entry.repository),
  };
}

// registry が今出している鍵が、固定した一覧に全部あるか。鍵の差し替えを見つけるための確認。
export async function keysMatchPinned(
  fetchFn: typeof fetch,
  pinned: RegistryKey[],
): Promise<boolean> {
  const body = await getJson(`${REGISTRY}-/npm/v1/keys`, fetchFn);
  if (!isRecord(body) || !Array.isArray(body.keys) || body.keys.length === 0)
    return false;
  return body.keys.every(
    (k) =>
      isRecord(k) && pinned.some((p) => p.keyid === k.keyid && p.key === k.key),
  );
}
