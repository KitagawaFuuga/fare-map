import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  fetchInstallHooks,
  installHooksFromTarball,
} from "@/scripts/automation/deps-tarball";

type Entry = { name: string; body?: string; type?: string };

function header(name: string, size: number, type: string): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write(type, 156);
  return h;
}

function block(body: string): Buffer {
  const b = Buffer.from(body, "utf8");
  return Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
}

function tar(entries: Entry[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const body = Buffer.from(e.body ?? "", "utf8");
    parts.push(header(e.name, body.length, e.type ?? "0"), block(e.body ?? ""));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

function paxRecord(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  let len = rest.length + 1;
  while (String(len).length + rest.length !== len)
    len = String(len).length + rest.length;
  return `${len}${rest}`;
}

function integrityOf(buf: Buffer): string {
  return "sha512-" + createHash("sha512").update(buf).digest("base64");
}

function pack(entries: Entry[]) {
  const tgz = gzipSync(tar(entries));
  return { tgz, integrity: integrityOf(tgz) };
}

const pj = (o: unknown) => JSON.stringify(o);

describe("installHooksFromTarball", () => {
  it("postinstall があれば scripts に入る", () => {
    const { tgz, integrity } = pack([
      {
        name: "package/package.json",
        body: pj({ scripts: { postinstall: "node x.js", test: "vitest" } }),
      },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: ["postinstall"],
      bindingGyp: false,
    });
  });

  it("複数のフックは名前順に並び、空文字や文字列でないものは数えない", () => {
    const { tgz, integrity } = pack([
      {
        name: "package/package.json",
        body: pj({
          scripts: {
            prepare: "a",
            install: "b",
            preinstall: "",
            postinstall: 1,
          },
        }),
      },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: ["install", "prepare"],
      bindingGyp: false,
    });
  });

  it("スクリプトが無くても binding.gyp があれば bindingGyp が true", () => {
    const { tgz, integrity } = pack([
      { name: "package/package.json", body: pj({ name: "a" }) },
      { name: "package/binding.gyp", body: "{}" },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: [],
      bindingGyp: true,
    });
  });

  it("深い場所の binding.gyp と package.json は数えない", () => {
    const { tgz, integrity } = pack([
      { name: "package/package.json", body: pj({ name: "a" }) },
      {
        name: "package/node_modules/x/package.json",
        body: pj({ scripts: { postinstall: "x" } }),
      },
      { name: "package/sub/binding.gyp", body: "{}" },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: [],
      bindingGyp: false,
    });
  });

  it("integrity が違えば error", () => {
    const { tgz } = pack([
      { name: "package/package.json", body: pj({ name: "a" }) },
    ]);
    const other = integrityOf(Buffer.from("other"));
    expect(installHooksFromTarball(tgz, other)).toHaveProperty("error");
  });

  it("sha512 以外や壊れた integrity は error", () => {
    const { tgz } = pack([
      { name: "package/package.json", body: pj({ name: "a" }) },
    ]);
    const sha1 = "sha1-" + createHash("sha1").update(tgz).digest("base64");
    expect(installHooksFromTarball(tgz, sha1)).toHaveProperty("error");
    expect(installHooksFromTarball(tgz, "sha512-!!!")).toHaveProperty("error");
    expect(installHooksFromTarball(tgz, "")).toHaveProperty("error");
  });

  it("package.json が無ければ error", () => {
    const { tgz, integrity } = pack([{ name: "package/index.js", body: "1" }]);
    expect(installHooksFromTarball(tgz, integrity)).toHaveProperty("error");
  });

  it("package.json の JSON が壊れていれば error", () => {
    const { tgz, integrity } = pack([
      { name: "package/package.json", body: "{oops" },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toHaveProperty("error");
  });

  it("直下に package.json が2つあれば error", () => {
    const { tgz, integrity } = pack([
      { name: "package/package.json", body: pj({}) },
      { name: "package/package.json", body: pj({}) },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toHaveProperty("error");
  });

  it("階層名が package/ でなくても読める", () => {
    const { tgz, integrity } = pack([
      {
        name: "foo-1.0.0/package.json",
        body: pj({ scripts: { install: "x" } }),
      },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: ["install"],
      bindingGyp: false,
    });
  });

  it("pax の path で長い名前を付けた package.json も読める", () => {
    // 見出しの名前は別物で、pax の path が本当の名前
    const rec = paxRecord("path", "package/package.json");
    const { tgz, integrity } = pack([
      { name: "PaxHeader/x", body: rec, type: "x" },
      {
        name: "package/short",
        body: pj({ scripts: { postinstall: "x" } }),
      },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: ["postinstall"],
      bindingGyp: false,
    });
  });

  it("pax の g（全体）の path は後続の見出しに引き継がれない", () => {
    const rec = paxRecord("comment", "hello");
    const { tgz, integrity } = pack([
      { name: "pax_global_header", body: rec, type: "g" },
      { name: "package/package.json", body: pj({ scripts: { prepare: "x" } }) },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: ["prepare"],
      bindingGyp: false,
    });
  });

  it("GNU の長い名前（L）でも読める", () => {
    const { tgz, integrity } = pack([
      {
        name: "././@LongLink",
        body: "package/package.json\0",
        type: "L",
      },
      { name: "package/xxxx", body: pj({ scripts: { install: "x" } }) },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: ["install"],
      bindingGyp: false,
    });
  });

  it("別の階層や .. を含む package.json は根として数えず error", () => {
    const a = pack([
      { name: "package/index.js", body: "1" },
      { name: "other/package.json", body: pj({}) },
    ]);
    expect(installHooksFromTarball(a.tgz, a.integrity)).toHaveProperty("error");
    const b = pack([
      { name: "package/index.js", body: "1" },
      { name: "package/../package.json", body: pj({}) },
    ]);
    expect(installHooksFromTarball(b.tgz, b.integrity)).toHaveProperty("error");
  });

  it("サイズ欄が壊れて本体が buffer を越える見出しは error", () => {
    const h = header("package/package.json", 0, "0");
    h.write("77777777777\0", 124);
    const tgz = gzipSync(Buffer.concat([h, Buffer.alloc(512)]));
    expect(installHooksFromTarball(tgz, integrityOf(tgz))).toHaveProperty(
      "error",
    );
  });

  it("展開後が上限を超える tgz は error", () => {
    const big = gzipSync(Buffer.alloc(201 * 1024 * 1024));
    expect(installHooksFromTarball(big, integrityOf(big))).toHaveProperty(
      "error",
    );
  });

  it("gzip でないデータは error", () => {
    const junk = Buffer.from("not gzip");
    expect(installHooksFromTarball(junk, integrityOf(junk))).toHaveProperty(
      "error",
    );
  });
});

describe("fetchInstallHooks", () => {
  const url = "https://registry.npmjs.org/a/-/a-1.0.0.tgz";

  it("registry の tgz を取って中身を調べる", async () => {
    const { tgz, integrity } = pack([
      { name: "package/package.json", body: pj({ scripts: { install: "x" } }) },
    ]);
    const fetchFn = vi.fn(
      async () => new Response(new Uint8Array(tgz), { status: 200 }),
    );
    const r = await fetchInstallHooks(
      url,
      integrity,
      fetchFn as unknown as typeof fetch,
    );
    expect(r).toEqual({ scripts: ["install"], bindingGyp: false });
    const init = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(init[1].redirect).toBe("error");
  });

  it("registry 以外の resolved は取りに行かず error", async () => {
    const fetchFn = vi.fn();
    const r = await fetchInstallHooks(
      "https://evil.example.com/a.tgz",
      "sha512-AAAA",
      fetchFn as unknown as typeof fetch,
    );
    expect(r).toHaveProperty("error");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("registry に似た別ホストの resolved も error", async () => {
    const fetchFn = vi.fn();
    const r = await fetchInstallHooks(
      "https://registry.npmjs.org.evil.com/a.tgz",
      "sha512-AAAA",
      fetchFn as unknown as typeof fetch,
    );
    expect(r).toHaveProperty("error");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("OK でない応答は error", async () => {
    const fetchFn = vi.fn(async () => new Response("no", { status: 404 }));
    const r = await fetchInstallHooks(
      url,
      "sha512-AAAA",
      fetchFn as unknown as typeof fetch,
    );
    expect(r).toHaveProperty("error");
  });

  it("fetch が throw しても error で返す", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("boom");
    });
    const r = await fetchInstallHooks(
      url,
      "sha512-AAAA",
      fetchFn as unknown as typeof fetch,
    );
    expect(r).toHaveProperty("error");
  });

  it("content-length が 100 MiB を超えれば error", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response("x", {
          status: 200,
          headers: { "content-length": String(101 * 1024 * 1024) },
        }),
    );
    const r = await fetchInstallHooks(
      url,
      "sha512-AAAA",
      fetchFn as unknown as typeof fetch,
    );
    expect(r).toHaveProperty("error");
  });
});
