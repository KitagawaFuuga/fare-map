import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_TAR_BYTES,
  fetchInstallHooks,
  installHooksFromTarball,
} from "@/scripts/automation/deps-tarball";

type Entry = {
  name: string;
  body?: string;
  type?: string;
  badSum?: boolean;
};

function header(
  name: string,
  size: number,
  type: string,
  badSum = false,
): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write(type, 156);
  return seal(h, badSum);
}

// checksum 欄を計算して書き直す
function seal(h: Buffer, badSum = false): Buffer {
  h.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of h) sum += b;
  if (badSum) sum += 1;
  h.write(sum.toString(8).padStart(6, "0"), 148);
  h[154] = 0;
  h[155] = 0x20;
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
    parts.push(
      header(e.name, body.length, e.type ?? "0", e.badSum),
      block(e.body ?? ""),
    );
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

  it("pax の g（全体）の見出しは中身が無害でも error", () => {
    const rec = paxRecord("comment", "hello");
    const { tgz, integrity } = pack([
      { name: "pax_global_header", body: rec, type: "g" },
      { name: "package/package.json", body: pj({}) },
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toHaveProperty("error");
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
    Buffer.from("77777777777").copy(h, 124);
    seal(h);
    // ガードが無くても読めてしまう形（空白で埋めた正しい JSON）にして、ガード自体を固定する
    const body = Buffer.from("{}".padEnd(512, " "));
    const tgz = gzipSync(Buffer.concat([h, body]));
    expect(installHooksFromTarball(tgz, integrityOf(tgz))).toHaveProperty(
      "error",
    );
  });

  it("展開後が上限を超える tgz は error（上限を 1 MiB にして 2 MiB を渡す）", () => {
    const { tgz, integrity } = pack([
      { name: "package/package.json", body: pj({}) },
      { name: "package/big.txt", body: "x".repeat(2 * 1024 * 1024) },
    ]);
    // 上限が無ければ通る中身なので、error は上限によるもの
    expect(installHooksFromTarball(tgz, integrity)).not.toHaveProperty("error");
    expect(
      installHooksFromTarball(tgz, integrity, { maxTarBytes: 1024 * 1024 }),
    ).toHaveProperty("error");
  });

  it("展開後の上限の既定は 200 MiB", () => {
    expect(MAX_TAR_BYTES).toBe(200 * 1024 * 1024);
  });

  it("gzip でないデータは error", () => {
    const junk = Buffer.from("not gzip");
    expect(installHooksFromTarball(junk, integrityOf(junk))).toHaveProperty(
      "error",
    );
  });
});

describe("installHooksFromTarball の見慣れない形は error", () => {
  const okPkg: Entry = { name: "package/package.json", body: pj({}) };
  const expectError = (entries: Entry[]) => {
    const { tgz, integrity } = pack(entries);
    expect(installHooksFromTarball(tgz, integrity)).toHaveProperty("error");
  };
  const paxPath = (p: string): Entry => ({
    name: "PaxHeader/x",
    body: paxRecord("path", p),
    type: "x",
  });

  it("空の区間・. ・.. を含む名前は error（見出し・pax・L のどれでも）", () => {
    for (const bad of [
      "package//x.json",
      "package/./package.json",
      "package/a/../package.json",
    ]) {
      expectError([okPkg, { name: bad, body: "1" }]);
      expectError([okPkg, paxPath(bad), { name: "package/z", body: "1" }]);
      expectError([
        okPkg,
        { name: "L", body: bad + "\0", type: "L" },
        { name: "package/z", body: "1" },
      ]);
    }
  });

  it("先頭の / や backslash を含む名前は error", () => {
    expectError([okPkg, { name: "/package/x", body: "1" }]);
    expectError([okPkg, { name: "package\\x", body: "1" }]);
    expectError([okPkg, paxPath("package/a\\b"), { name: "z", body: "1" }]);
  });

  it("pax の path や長い名前の中の NUL は error", () => {
    expectError([okPkg, paxPath("package/a\0b"), { name: "z", body: "1" }]);
    expectError([
      okPkg,
      { name: "L", body: "package/a\0b\0", type: "L" },
      { name: "z", body: "1" },
    ]);
  });

  it("ファイルの名前の末尾の / は error", () => {
    expectError([okPkg, { name: "package/dir/", body: "1" }]);
  });

  it("許していない typeflag は error", () => {
    for (const t of ["1", "2", "3", "4", "6", "7", "K", "g"]) {
      expectError([okPkg, { name: "package/x", body: "", type: t }]);
    }
  });

  it("最初の 0 ブロックの後に 0 でないバイトがあれば error", () => {
    const t = Buffer.concat([
      tar([okPkg]),
      Buffer.alloc(512),
      Buffer.from("x"),
    ]);
    const tgz = gzipSync(t);
    expect(installHooksFromTarball(tgz, integrityOf(tgz))).toHaveProperty(
      "error",
    );
  });

  it("0 ブロックの後に隠した package.json があれば error", () => {
    const hidden = tar([
      { name: "package/package.json", body: pj({ scripts: { install: "x" } }) },
    ]);
    const tgz = gzipSync(Buffer.concat([tar([okPkg]), hidden]));
    expect(installHooksFromTarball(tgz, integrityOf(tgz))).toHaveProperty(
      "error",
    );
  });

  it("許していない pax のキー（size・linkpath）は error", () => {
    for (const k of ["size", "linkpath", "SCHILY.x"]) {
      expectError([
        { name: "PaxHeader/x", body: paxRecord(k, "1"), type: "x" },
        okPkg,
      ]);
    }
  });

  it("許している pax のキーは通る", () => {
    const body = ["mtime", "uid", "gid", "uname", "gname", "charset", "comment"]
      .map((k) => paxRecord(k, "1"))
      .join("");
    const { tgz, integrity } = pack([
      { name: "PaxHeader/x", body, type: "x" },
      okPkg,
    ]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: [],
      bindingGyp: false,
    });
  });

  it("壊れた pax の記録（長さが違う・= が無い）は error", () => {
    expectError([
      { name: "PaxHeader/x", body: "99 path=x\n", type: "x" },
      okPkg,
    ]);
    expectError([{ name: "PaxHeader/x", body: "8 nokey\n", type: "x" }, okPkg]);
  });

  it("見出しの checksum が合わなければ error", () => {
    expectError([{ ...okPkg, badSum: true }]);
  });

  it("根の package.json や binding.gyp と同じ名前の階層は error", () => {
    expectError([okPkg, { name: "package/binding.gyp", type: "5" }]);
    expectError([{ name: "package/package.json", type: "5" }, okPkg]);
  });

  it("大文字小文字だけ違う package.json や binding.gyp は error", () => {
    expectError([okPkg, { name: "package/Package.json", body: "{}" }]);
    expectError([okPkg, { name: "package/BINDING.GYP", body: "{}" }]);
  });

  it("L や pax で名付けた package.json と、見出しの package.json の重複は error", () => {
    expectError([
      okPkg,
      { name: "L", body: "package/package.json\0", type: "L" },
      { name: "package/z", body: pj({}) },
    ]);
    expectError([
      okPkg,
      paxPath("package/package.json"),
      { name: "package/z", body: pj({}) },
    ]);
  });
});

describe("pax と長い名前の重なり", () => {
  const okPkg: Entry = { name: "package/package.json", body: pj({}) };
  const z: Entry = { name: "package/z", body: "1" };
  const expectError = (entries: Entry[]) => {
    const { tgz, integrity } = pack(entries);
    expect(installHooksFromTarball(tgz, integrity)).toHaveProperty("error");
  };
  const x = (body: string): Entry => ({ name: "PaxHeader/x", body, type: "x" });
  const L = (name: string): Entry => ({
    name: "L",
    body: name + String.fromCharCode(0),
    type: "L",
  });
  const BS = String.fromCharCode(92);

  it("x(path) の後に L が来たら error", () => {
    expectError([okPkg, x(paxRecord("path", "package/a")), L("package/b"), z]);
  });
  it("L の後に x(path) が来たら error", () => {
    expectError([okPkg, L("package/b"), x(paxRecord("path", "package/a")), z]);
  });
  it("x の後に path の無い x が続いても error", () => {
    expectError([
      okPkg,
      x(paxRecord("path", "package/a")),
      x(paxRecord("mtime", "1")),
      z,
    ]);
  });
  it("L が続けて2つ来たら error", () => {
    expectError([okPkg, L("package/a"), L("package/b"), z]);
  });
  it("path の無い x の後に普通のファイルが来るのは通る", () => {
    const { tgz, integrity } = pack([x(paxRecord("mtime", "1")), okPkg]);
    expect(installHooksFromTarball(tgz, integrity)).toEqual({
      scripts: [],
      bindingGyp: false,
    });
  });
  it("終端までに実体が来ない x や L は error", () => {
    expectError([okPkg, x(paxRecord("path", "package/a"))]);
    expectError([okPkg, L("package/a")]);
  });
  it("pax の path が / で始まる名前は error（根の不一致では拾えない形）", () => {
    expectError([okPkg, x(paxRecord("path", "/package/a")), z]);
  });
  it("pax の path の backslash は error", () => {
    expectError([okPkg, x(paxRecord("path", "package/a" + BS + "b")), z]);
  });
  it("pax の長さが数字でない記録は error", () => {
    expectError([okPkg, x("zz path=package/a" + String.fromCharCode(10)), z]);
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
