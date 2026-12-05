// npm の tarball を取り、メモリの上だけで中身を読んで、インストール時に動くものを探す。
// tarball は外部の入力なので、少しでも変なら throw せず { error } で返す（疑わしきは止める）。
import { createHash, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";

export type InstallHooks = { scripts: string[]; bindingGyp: boolean };

const REGISTRY = "https://registry.npmjs.org/";
const HOOK_NAMES = ["install", "postinstall", "preinstall", "prepare"];
const MAX_TAR_BYTES = 200 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const BLOCK = 512;
const INTEGRITY_RE = /^sha512-([A-Za-z0-9+/]{86}==)$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function integrityMatches(tgz: Buffer, integrity: string): boolean {
  const m = INTEGRITY_RE.exec(integrity);
  if (!m) return false;
  const want = Buffer.from(m[1] ?? "", "base64");
  const got = createHash("sha512").update(tgz).digest();
  return want.length === got.length && timingSafeEqual(want, got);
}

// NUL か終端までの文字列
function cstring(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len);
  const nul = slice.indexOf(0);
  return (nul === -1 ? slice : slice.subarray(0, nul)).toString("utf8");
}

function parseSize(buf: Buffer, off: number): number | null {
  const raw = cstring(buf, off + 124, 12).trim();
  if (!/^[0-7]+$/.test(raw)) return null;
  const n = parseInt(raw, 8);
  return Number.isSafeInteger(n) ? n : null;
}

// pax の本体は「<長さ> <key>=<value>\n」の並び。長さは行全体のバイト数。
function parsePax(body: Buffer): Map<string, string> | null {
  const out = new Map<string, string>();
  let pos = 0;
  while (pos < body.length) {
    const sp = body.indexOf(0x20, pos);
    if (sp === -1) return null;
    const lenStr = body.subarray(pos, sp).toString("ascii");
    if (!/^[0-9]+$/.test(lenStr)) return null;
    const len = Number(lenStr);
    if (len <= sp - pos + 1 || pos + len > body.length) return null;
    if (body[pos + len - 1] !== 0x0a) return null;
    const rec = body.subarray(sp + 1, pos + len - 1).toString("utf8");
    const eq = rec.indexOf("=");
    if (eq === -1) return null;
    out.set(rec.slice(0, eq), rec.slice(eq + 1));
    pos += len;
  }
  return out;
}

type TarFile = { name: string; body: Buffer };

function readTar(tar: Buffer): TarFile[] | { error: string } {
  const files: TarFile[] = [];
  let off = 0;
  let paxPath: string | null = null;
  let longName: string | null = null;
  while (off + BLOCK <= tar.length) {
    const h = tar.subarray(off, off + BLOCK);
    if (h.every((b) => b === 0)) break; // 終端（0 のブロック）
    const size = parseSize(tar, off);
    if (size === null) return { error: "tar の見出しのサイズが読めない" };
    const dataStart = off + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) return { error: "tar の本体が buffer を越える" };
    const body = tar.subarray(dataStart, dataEnd);
    off = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    const type = String.fromCharCode(h[156] ?? 0);
    if (type === "x" || type === "g") {
      const rec = parsePax(body);
      if (rec === null) return { error: "pax の見出しが読めない" };
      if (type === "g") {
        // 全体に効く path は、後ろ全部の名前を書き換えるので受けない
        if (rec.has("path")) return { error: "pax の g に path がある" };
      } else {
        paxPath = rec.get("path") ?? null;
      }
      continue;
    }
    if (type === "L") {
      longName = cstring(body, 0, body.length);
      continue;
    }
    let name = cstring(h, 0, 100);
    const prefix = cstring(h, 345, 155);
    if (prefix !== "" && cstring(h, 257, 5) === "ustar")
      name = `${prefix}/${name}`;
    if (paxPath !== null) name = paxPath;
    else if (longName !== null) name = longName;
    paxPath = null;
    longName = null;
    // 通常のファイルと、階層の見出し以外は中身を見ない
    if (type === "0" || type === "\0") files.push({ name, body });
    else if (type === "5")
      files.push({ name: name.replace(/\/+$/, ""), body: Buffer.alloc(0) });
  }
  return files;
}

export function installHooksFromTarball(
  tgz: Buffer,
  integrity: string,
): InstallHooks | { error: string } {
  if (!integrityMatches(tgz, integrity))
    return { error: "tarball の integrity が合わない" };
  let tar: Buffer;
  try {
    tar = gunzipSync(tgz, { maxOutputLength: MAX_TAR_BYTES });
  } catch (e) {
    return { error: `tarball を展開できない: ${message(e).slice(0, 80)}` };
  }
  const files = readTar(tar);
  if ("error" in files) return files;
  if (files.length === 0) return { error: "tarball が空" };

  const root = files[0]?.name.split("/")[0] ?? "";
  let pkgJson: Buffer | null = null;
  let pkgCount = 0;
  let bindingGyp = false;
  for (const f of files) {
    const parts = f.name.split("/");
    if (
      f.name.startsWith("/") ||
      parts.includes("..") ||
      root === "" ||
      parts[0] !== root
    )
      return {
        error: `tarball の名前が不正: ${JSON.stringify(f.name.slice(0, 80))}`,
      };
    // 1つ目の階層の直下（階層/名前）だけを見る
    if (parts.length !== 2) continue;
    if (parts[1] === "package.json") {
      pkgCount++;
      pkgJson = f.body;
    } else if (parts[1] === "binding.gyp") {
      bindingGyp = true;
    }
  }
  if (pkgCount !== 1 || pkgJson === null)
    return { error: `package.json が ${pkgCount} 個ある（1個のはず）` };

  let parsed: unknown;
  try {
    parsed = JSON.parse(pkgJson.toString("utf8"));
  } catch {
    return { error: "package.json の JSON が壊れている" };
  }
  if (!isRecord(parsed)) return { error: "package.json がオブジェクトでない" };
  const scripts = isRecord(parsed.scripts) ? parsed.scripts : {};
  return {
    scripts: HOOK_NAMES.filter((n) => {
      const s = scripts[n];
      return typeof s === "string" && s !== "";
    }).sort(),
    bindingGyp,
  };
}

export async function fetchInstallHooks(
  resolved: string,
  integrity: string,
  fetchFn: typeof fetch,
): Promise<InstallHooks | { error: string }> {
  if (!resolved.startsWith(REGISTRY))
    return {
      error: `resolved が registry でない: ${JSON.stringify(resolved.slice(0, 80))}`,
    };
  try {
    const res = await fetchFn(resolved, {
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return { error: `${resolved} が ${res.status} を返した` };
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES)
      return { error: "tarball が大きすぎる" };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD_BYTES)
      return { error: "tarball が大きすぎる" };
    return installHooksFromTarball(buf, integrity);
  } catch (e) {
    return { error: `${resolved} を取れない: ${message(e).slice(0, 80)}` };
  }
}
