import { afterEach, describe, expect, it, vi } from "vitest";
import { ROUTE_URL_TIMEOUT_MS, buildRouteUrl } from "@/lib/server/route-url";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("buildRouteUrl", () => {
  it("API キーが無ければ Google Maps transit リンクを返す", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "");
    const url = await buildRouteUrl("新宿", "高尾");
    expect(url).toContain("google.com/maps/dir");
    expect(url).toContain("travelmode=transit");
    expect(url).toContain(encodeURIComponent("新宿駅"));
  });

  it("API キーがあれば駅すぱあとの ResourceURI を返す", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            ResultSet: { ResourceURI: "https://roote.ekispert.net/result?x=1" },
          }),
      }),
    );
    const url = await buildRouteUrl("新宿", "高尾");
    expect(url).toBe("https://roote.ekispert.net/result?x=1");
  });

  it("駅すぱあとが応答しないときは、待ち続けず Google Maps にフォールバック", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    // 中断されるまで応答しない
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      ),
    );
    const url = buildRouteUrl("新宿", "高尾");
    await vi.advanceTimersByTimeAsync(ROUTE_URL_TIMEOUT_MS);
    await expect(url).resolves.toContain("google.com/maps/dir");
  });

  it("駅すぱあとが失敗したら Google Maps にフォールバック", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    const url = await buildRouteUrl("新宿", "高尾");
    expect(url).toContain("google.com/maps/dir");
  });

  it("レスポンスの形が想定外（ResourceURI が数値）なら Google Maps にフォールバック", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ ResultSet: { ResourceURI: 123 } }),
      }),
    );
    const url = await buildRouteUrl("新宿", "高尾");
    expect(url).toContain("google.com/maps/dir");
    expect(url).toContain("travelmode=transit");
  });

  it("レスポンスの形が想定外（無関係なキー）なら Google Maps にフォールバック", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ foo: "bar" }),
      }),
    );
    const url = await buildRouteUrl("新宿", "高尾");
    expect(url).toContain("google.com/maps/dir");
    expect(url).toContain("travelmode=transit");
  });

  it("ResourceURI が非 http(s) スキームなら Google Maps にフォールバック", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            ResultSet: { ResourceURI: "javascript:alert(1)" },
          }),
      }),
    );
    const url = await buildRouteUrl("新宿", "高尾");
    expect(url).toContain("google.com/maps/dir");
    expect(url).toContain("travelmode=transit");
  });

  const GOOGLE_URL =
    "https://www.google.com/maps/dir/?api=1&origin=%E6%96%B0%E5%AE%BF%E9%A7%85&destination=%E9%AB%98%E5%B0%BE%E9%A7%85&travelmode=transit";

  function stubEkispert(ok: boolean, body: unknown) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok,
      json: () => Promise.resolve(body),
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("Google マップのリンクは api=1 と駅付きの発着を含む完全な URL になる", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "");
    expect(await buildRouteUrl("新宿", "高尾")).toBe(GOOGLE_URL);
  });

  it("API キーが無ければ駅すぱあとに問い合わせない", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "");
    const fetchMock = stubEkispert(true, {
      ResultSet: { ResourceURI: "https://roote.ekispert.net/result?x=1" },
    });
    await buildRouteUrl("新宿", "高尾");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("駅すぱあとにはキーと発着駅を付けて問い合わせる", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    const fetchMock = stubEkispert(true, {
      ResultSet: { ResourceURI: "https://roote.ekispert.net/result?x=1" },
    });
    await buildRouteUrl("新宿", "高尾");
    const requested = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requested.origin + requested.pathname).toBe(
      "https://api.ekispert.jp/v1/json/search/course/light",
    );
    expect(requested.searchParams.get("key")).toBe("testkey");
    expect(requested.searchParams.get("from")).toBe("新宿");
    expect(requested.searchParams.get("to")).toBe("高尾");
  });

  it("応答が失敗（ok でない）なら本文に URL があっても Google マップにする", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    stubEkispert(false, {
      ResultSet: { ResourceURI: "https://roote.ekispert.net/result?x=1" },
    });
    expect(await buildRouteUrl("新宿", "高尾")).toBe(GOOGLE_URL);
  });

  it("http の ResourceURI もそのまま返す", async () => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    stubEkispert(true, {
      ResultSet: { ResourceURI: "http://roote.ekispert.net/result?x=1" },
    });
    expect(await buildRouteUrl("新宿", "高尾")).toBe(
      "http://roote.ekispert.net/result?x=1",
    );
  });

  it.each([
    ["URL として読めない", "not a url"],
    ["空文字", ""],
  ])("ResourceURI が%sなら Google マップにする", async (_label, uri) => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    stubEkispert(true, { ResultSet: { ResourceURI: uri } });
    expect(await buildRouteUrl("新宿", "高尾")).toBe(GOOGLE_URL);
  });

  it.each([
    ["本文が空", undefined],
    ["ResultSet が無い", {}],
  ])("%sなら Google マップにする", async (_label, body) => {
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    stubEkispert(true, body);
    expect(await buildRouteUrl("新宿", "高尾")).toBe(GOOGLE_URL);
  });

  it("応答のあとは中断用のタイマーを残さない", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EKISPERT_API_KEY", "testkey");
    stubEkispert(true, {
      ResultSet: { ResourceURI: "https://roote.ekispert.net/result?x=1" },
    });
    await buildRouteUrl("新宿", "高尾");
    expect(vi.getTimerCount()).toBe(0);
  });
});
