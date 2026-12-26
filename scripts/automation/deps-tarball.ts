// npm の tarball を取り、メモリの上だけで中身を読んで、インストール時に動くものを探す。
// tarball は外部の入力なので、少しでも変なら throw せず { error } で返す（疑わしきは止める）。
import { createHash, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";

export type InstallHooks = { scripts: string[]; bindingGyp: boolean };

const REGISTRY = "https://registry.npmjs.org/";
const HOOK_NAMES = ["install", "postinstall", "preinstall", "prepare"];
export const MAX_TAR_BYTES = 200 * 1024 * 1024;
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
// 知らないキー（size・linkpath など、展開結果を変えうるもの）は error にする。
const PAX_KEYS = new Set([
  "path",
  "mtime",
  "atime",
  "ctime",
  "uname",
  "gname",
  "uid",
  "gid",
  "charset",
  "comment",
]);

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
    const key = rec.slice(0, eq);
    if (!PAX_KEYS.has(key)) return null;
    out.set(key, rec.slice(eq + 1));
    pos += len;
  }
  return out;
}

// 正規の名前だけ通す。展開側（node-tar）が違う場所に解釈しうる形は全部 false。
function canonicalName(name: string, isDir: boolean): boolean {
  if (name === "" || name.includes("\0") || name.includes("\\")) return false;
  if (name.startsWith("/")) return false;
  const parts = (isDir ? name.replace(/\/$/, "") : name).split("/");
  return parts.every((p) => p !== "" && p !== "." && p !== "..");
}

function checksumOk(h: Buffer): boolean {
  const raw = cstring(h, 148, 8).trim();
  if (!/^[0-7]+$/.test(raw)) return false;
  let sum = 0;
  for (let i = 0; i < BLOCK; i++)
    sum += i >= 148 && i < 156 ? 0x20 : (h[i] ?? 0);
  return sum === parseInt(raw, 8);
}

type TarFile = { name: string; body: Buffer; isDir: boolean };

function readTar(tar: Buffer): TarFile[] | { error: string } {
  const files: TarFile[] = [];
  let off = 0;
  let paxPath: string | null = null;
  let longName: string | null = null;
  // x か L を読んで、まだ実体の見出しが来ていない状態。
  // node-tar は後に来た方を勝たせたり x を重ねたりするので、重なりは読み方が割れる。許さない。
  let pending = false;
  while (off < tar.length) {
    if (off + BLOCK > tar.length) return { error: "tar の末尾が中途半端" };
    const h = tar.subarray(off, off + BLOCK);
    if (h.every((b) => b === 0)) {
      // 終端の後ろに何かあれば、npm だけが読む部分を隠せるので許さない
      if (tar.subarray(off).some((b) => b !== 0))
        return { error: "tar の終端の後ろに 0 でないバイトがある" };
      break;
    }
    if (!checksumOk(h)) return { error: "tar の見出しの checksum が合わない" };
    const size = parseSize(tar, off);
    if (size === null) return { error: "tar の見出しのサイズが読めない" };
    const dataStart = off + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) return { error: "tar の本体が buffer を越える" };
    const body = tar.subarray(dataStart, dataEnd);
    off = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    const type = String.fromCharCode(h[156] ?? 0);
    if (!["0", "\0", "5", "x", "L"].includes(type))
      return {
        error: `tar の typeflag を許していない: ${JSON.stringify(type)}`,
      };
    if ((type === "x" || type === "L") && pending)
      return { error: "x や L の見出しが実体の前に重なっている" };
    if (type === "x") {
      pending = true;
      const rec = parsePax(body);
      if (rec === null) return { error: "pax の見出しが読めない" };
      paxPath = rec.get("path") ?? null;
      continue;
    }
    if (type === "L") {
      pending = true;
      // 末尾の NUL 1つは普通。途中の NUL は canonicalName が落とす
      longName = body.toString("utf8").replace(/\0$/, "");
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
    pending = false;
    const isDir = type === "5";
    if (!canonicalName(name, isDir))
      return {
        error: `tarball の名前が不正: ${JSON.stringify(name.slice(0, 80))}`,
      };
    files.push({
      name: isDir ? name.replace(/\/$/, "") : name,
      body: isDir ? Buffer.alloc(0) : body,
      isDir,
    });
  }
  if (pending)
    return { error: "x や L の後に実体の見出しが来ないまま終わった" };
  return files;
}

export function installHooksFromTarball(
  tgz: Buffer,
  integrity: string,
  opts: { maxTarBytes?: number } = {},
): InstallHooks | { error: string } {
  if (!integrityMatches(tgz, integrity))
    return { error: "tarball の integrity が合わない" };
  let tar: Buffer;
  try {
    tar = gunzipSync(tgz, {
      maxOutputLength: opts.maxTarBytes ?? MAX_TAR_BYTES,
    });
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
    if (parts[0] !== root)
      return {
        error: `tarball の名前が不正: ${JSON.stringify(f.name.slice(0, 80))}`,
      };
    // 1つ目の階層の直下（階層/名前）だけを見る
    if (parts.length !== 2) continue;
    const base = (parts[1] ?? "").toLowerCase();
    if (base === "package.json" || base === "binding.gyp") {
      // 大文字小文字違いや階層の見出しは、npm 側の解釈とずれうるので許さない
      if (f.isDir || parts[1] !== base)
        return {
          error: `根の ${base} が紛らわしい形: ${JSON.stringify(f.name)}`,
        };
      if (base === "package.json") {
        pkgCount++;
        pkgJson = f.body;
      } else bindingGyp = true;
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
