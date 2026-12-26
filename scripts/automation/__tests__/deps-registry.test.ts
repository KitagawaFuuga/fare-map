import { createSign, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  fetchPackument,
  keysMatchPinned,
  verifySignature,
  versionInfo,
  type RegistryKey,
} from "@/scripts/automation/deps-registry";

function makeKey(keyid: string, expires: string | null) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const key = publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64");
  const info: RegistryKey = { keyid, key, expires };
  const sign = (msg: string) =>
    createSign("sha256").update(msg).sign(privateKey).toString("base64");
  return { info, sign };
}

const INTEG = "sha512-AAAA";
const published = new Date("2024-06-01T00:00:00Z");

function fakeFetch(res: {
  status?: number;
  body?: string;
  throws?: boolean;
}): typeof fetch {
  return (async () => {
    if (res.throws) throw new Error("network down");
    return new Response(res.body ?? "", { status: res.status ?? 200 });
  }) as typeof fetch;
}

describe("verifySignature", () => {
  it("既知の鍵による正しい署名なら true", () => {
    const k = makeKey("K1", null);
    const sig = k.sign(`foo@1.0.0:${INTEG}`);
    expect(
      verifySignature(
        "foo",
        "1.0.0",
        INTEG,
        [{ keyid: "K1", sig }],
        [k.info],
        published,
      ),
    ).toBe(true);
  });

  it("別の版の署名なら false", () => {
    const k = makeKey("K1", null);
    const sig = k.sign(`foo@1.0.1:${INTEG}`);
    expect(
      verifySignature(
        "foo",
        "1.0.0",
        INTEG,
        [{ keyid: "K1", sig }],
        [k.info],
        published,
      ),
    ).toBe(false);
  });

  it("別の integrity の署名なら false", () => {
    const k = makeKey("K1", null);
    const sig = k.sign(`foo@1.0.0:sha512-BBBB`);
    expect(
      verifySignature(
        "foo",
        "1.0.0",
        INTEG,
        [{ keyid: "K1", sig }],
        [k.info],
        published,
      ),
    ).toBe(false);
  });

  it("keyid が一覧に無ければ false", () => {
    const k = makeKey("K1", null);
    const sig = k.sign(`foo@1.0.0:${INTEG}`);
    expect(
      verifySignature(
        "foo",
        "1.0.0",
        INTEG,
        [{ keyid: "OTHER", sig }],
        [k.info],
        published,
      ),
    ).toBe(false);
  });

  it("期限より後に公開された版を期限切れの鍵で署名していれば false", () => {
    const k = makeKey("K1", "2023-01-01T00:00:00.000Z");
    const sig = k.sign(`foo@1.0.0:${INTEG}`);
    expect(
      verifySignature(
        "foo",
        "1.0.0",
        INTEG,
        [{ keyid: "K1", sig }],
        [k.info],
        published,
      ),
    ).toBe(false);
  });

  it("期限前に公開された版を、のちに期限切れになった鍵で署名していれば true", () => {
    const k = makeKey("K1", "2025-01-01T00:00:00.000Z");
    const sig = k.sign(`foo@1.0.0:${INTEG}`);
    expect(
      verifySignature(
        "foo",
        "1.0.0",
        INTEG,
        [{ keyid: "K1", sig }],
        [k.info],
        published,
      ),
    ).toBe(true);
  });

  it("期限が壊れた鍵は使わず false", () => {
    const k = makeKey("K1", "not-a-date");
    const sig = k.sign(`foo@1.0.0:${INTEG}`);
    expect(
      verifySignature(
        "foo",
        "1.0.0",
        INTEG,
        [{ keyid: "K1", sig }],
        [k.info],
        published,
      ),
    ).toBe(false);
  });

  it("壊れた署名が混ざっていても、正しい署名が1つあれば true", () => {
    const k = makeKey("K1", null);
    const sig = k.sign(`foo@1.0.0:${INTEG}`);
    const sigs = [
      { keyid: "K1", sig: "!!!" },
      { keyid: "K1", sig },
    ];
    expect(
      verifySignature("foo", "1.0.0", INTEG, sigs, [k.info], published),
    ).toBe(true);
  });

  it("署名が配列でない・空・壊れた鍵なら throw せず false", () => {
    const k = makeKey("K1", null);
    const bad: RegistryKey = { keyid: "K1", key: "AAAA", expires: null };
    expect(
      verifySignature("foo", "1.0.0", INTEG, undefined, [k.info], published),
    ).toBe(false);
    expect(
      verifySignature("foo", "1.0.0", INTEG, [], [k.info], published),
    ).toBe(false);
    expect(
      verifySignature(
        "foo",
        "1.0.0",
        INTEG,
        [{ keyid: "K1", sig: "AAAA" }],
        [bad],
        published,
      ),
    ).toBe(false);
  });

  it("実在の minimatch@11.0.10 の署名を、同梱の鍵一覧で確かめられる", () => {
    const keys = JSON.parse(
      readFileSync(
        new URL("../npm-registry-keys.json", import.meta.url),
        "utf8",
      ),
    ) as RegistryKey[];
    const integrity =
      "sha512-L3/cjhQ5E6lft0VCp/2mO3Ic74RnutKy3rz7iGwp/6w1hKcO262g2rbfacFyw6eBig5OdI0nu5PpuA0/WQs9Tw==";
    const sigs = [
      {
        keyid: "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U",
        sig: "MEUCIQDljvn5BrpBKObEYZmypD3rCgNAcyO58paawOq2O2a0qgIgEgPSEdJqNKcQ2CTJ/M0nHEq/rznlg5mu54x79+pgGS8=",
      },
    ];
    const at = new Date("2026-11-30T19:39:15.988Z");
    expect(
      verifySignature("minimatch", "11.0.10", integrity, sigs, keys, at),
    ).toBe(true);
    expect(
      verifySignature("minimatch", "11.0.9", integrity, sigs, keys, at),
    ).toBe(false);
  });
});

describe("fetchPackument", () => {
  it("200 なら JSON を返し、scope 付きの名前は %2f で取る", async () => {
    let url = "";
    const f = (async (u: string | URL | Request) => {
      url = String(u);
      return new Response(JSON.stringify({ name: "@a/b" }), { status: 200 });
    }) as typeof fetch;
    expect(await fetchPackument("@a/b", f)).toEqual({ name: "@a/b" });
    expect(url).toBe("https://registry.npmjs.org/@a%2fb");
  });

  it("リダイレクトは追わず、時間の上限を付けて取る", async () => {
    let init: RequestInit | undefined;
    const f = (async (_u: string | URL | Request, i?: RequestInit) => {
      init = i;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    await fetchPackument("foo", f);
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("scope 無しの名前はそのまま付ける", async () => {
    let url = "";
    const f = (async (u: string | URL | Request) => {
      url = String(u);
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    await fetchPackument("foo", f);
    expect(url).toBe("https://registry.npmjs.org/foo");
  });

  it("404・500・壊れた JSON・通信失敗は throw せず error を返す", async () => {
    for (const res of [
      { status: 404 },
      { status: 500 },
      { status: 200, body: "{not json" },
      { throws: true },
    ]) {
      const r = await fetchPackument("foo", fakeFetch(res));
      expect(r).toEqual({ error: expect.any(String) });
    }
  });

  it("名前の形が不正なら取りに行かず error", async () => {
    let called = false;
    const f = (async () => {
      called = true;
      return new Response("{}");
    }) as typeof fetch;
    expect(await fetchPackument("../evil", f)).toEqual({
      error: expect.any(String),
    });
    expect(called).toBe(false);
  });
});

function packument(
  over: {
    repo?: unknown;
    user?: unknown;
    integrity?: string;
    time?: unknown;
  } = {},
) {
  return {
    time: over.time ?? { "1.0.0": "2024-06-01T00:00:00.000Z" },
    // 最新版の repository。判定する版のものではないので使わない
    repository: { url: "git+https://github.com/latest/other.git" },
    versions: {
      "1.0.0": {
        repository:
          over.repo === undefined
            ? { url: "git+https://github.com/o/r.git" }
            : over.repo,
        _npmUser:
          over.user === undefined
            ? { name: "GitHub Actions", trustedPublisher: { id: "github" } }
            : over.user,
        dist: {
          integrity: over.integrity ?? INTEG,
          signatures: [],
          attestations: { url: "x" },
        },
      },
    },
  };
}

describe("versionInfo", () => {
  it("公開日・公開した人・来歴・リポジトリを読む", () => {
    const r = versionInfo(packument(), "foo", "1.0.0", INTEG, []);
    expect(r).toEqual({
      publishedAt: new Date("2024-06-01T00:00:00.000Z"),
      publisher: { name: "GitHub Actions", trustedPublisherId: "github" },
      signatureOk: false,
      hasProvenance: true,
      repository: "https://github.com/o/r",
    });
  });

  it("trustedPublisher が無ければ trustedPublisherId は null", () => {
    const r = versionInfo(
      packument({ user: { name: "alice" } }),
      "foo",
      "1.0.0",
      INTEG,
      [],
    );
    expect(r).toMatchObject({
      publisher: { name: "alice", trustedPublisherId: null },
    });
  });

  it("time に版が無ければ error", () => {
    expect(
      versionInfo(packument({ time: {} }), "foo", "1.0.0", INTEG, []),
    ).toEqual({
      error: expect.any(String),
    });
  });

  it("_npmUser が無ければ error", () => {
    expect(
      versionInfo(packument({ user: null }), "foo", "1.0.0", INTEG, []),
    ).toEqual({
      error: expect.any(String),
    });
  });

  it("integrity が lockfile と違えば error", () => {
    expect(versionInfo(packument(), "foo", "1.0.0", "sha512-ZZZZ", [])).toEqual(
      {
        error: expect.any(String),
      },
    );
  });

  it("packument が壊れていれば error", () => {
    expect(versionInfo(null, "foo", "1.0.0", INTEG, [])).toEqual({
      error: expect.any(String),
    });
    expect(versionInfo({ error: "x" }, "foo", "1.0.0", INTEG, [])).toEqual({
      error: expect.any(String),
    });
  });

  it("repository が github.com 以外・形の崩れた URL・無いときは null", () => {
    for (const repo of [
      { url: "git+https://gitlab.com/o/r.git" },
      { url: "https://github.com.evil.example/o/r" },
      { url: "https://github.com/o" },
      { url: "https://github.com/o/r/extra" },
      { url: "not a url" },
      { url: 5 },
      "https://github.com/o/r",
      null,
    ]) {
      const r = versionInfo(packument({ repo }), "foo", "1.0.0", INTEG, []);
      expect(r).toMatchObject({ repository: null });
    }
  });

  it("トップレベル（最新版）の repository は使わず、判定する版の repository を読む", () => {
    const p = packument();
    delete (p.versions["1.0.0"] as { repository?: unknown }).repository;
    expect(versionInfo(p, "foo", "1.0.0", INTEG, [])).toMatchObject({
      repository: null,
    });
  });

  it("ssh・git 形式の github.com URL も正規化する", () => {
    for (const url of [
      "git+ssh://git@github.com/o/r.git",
      "git://github.com/o/r.git",
      "https://github.com/o/r",
    ]) {
      const r = versionInfo(
        packument({ repo: { url } }),
        "foo",
        "1.0.0",
        INTEG,
        [],
      );
      expect(r).toMatchObject({ repository: "https://github.com/o/r" });
    }
  });

  it("署名が正しければ signatureOk が true になる", () => {
    const k = makeKey("K1", null);
    const p = packument();
    p.versions["1.0.0"].dist.signatures = [
      { keyid: "K1", sig: k.sign(`foo@1.0.0:${INTEG}`) },
    ] as never[];
    expect(versionInfo(p, "foo", "1.0.0", INTEG, [k.info])).toMatchObject({
      signatureOk: true,
    });
  });
});

describe("keysMatchPinned", () => {
  const pinned: RegistryKey[] = [
    { keyid: "K1", key: "AAA", expires: null },
    { keyid: "K2", key: "BBB", expires: "2025-01-29T00:00:00.000Z" },
  ];
  const body = (keys: unknown[]) => JSON.stringify({ keys });

  it("registry の鍵が全部固定した一覧にあれば true", async () => {
    const f = fakeFetch({
      body: body([{ keyid: "K1", key: "AAA", expires: null }]),
    });
    expect(await keysMatchPinned(f, pinned)).toBe(true);
  });

  it("知らない鍵があれば false", async () => {
    const f = fakeFetch({
      body: body([
        { keyid: "K1", key: "AAA", expires: null },
        { keyid: "K3", key: "CCC", expires: null },
      ]),
    });
    expect(await keysMatchPinned(f, pinned)).toBe(false);
  });

  it("keyid が同じでも key の中身が違えば false", async () => {
    const f = fakeFetch({
      body: body([{ keyid: "K1", key: "EVIL", expires: null }]),
    });
    expect(await keysMatchPinned(f, pinned)).toBe(false);
  });

  it("取得に失敗・壊れた応答・鍵が空なら false", async () => {
    expect(await keysMatchPinned(fakeFetch({ status: 500 }), pinned)).toBe(
      false,
    );
    expect(await keysMatchPinned(fakeFetch({ throws: true }), pinned)).toBe(
      false,
    );
    expect(await keysMatchPinned(fakeFetch({ body: "{x" }), pinned)).toBe(
      false,
    );
    expect(await keysMatchPinned(fakeFetch({ body: body([]) }), pinned)).toBe(
      false,
    );
  });
});
