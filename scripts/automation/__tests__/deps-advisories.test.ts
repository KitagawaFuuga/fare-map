import { describe, expect, it, vi } from "vitest";
import { highAdvisories } from "@/scripts/automation/deps-advisories";

type Sent = { url: string; init: RequestInit | undefined; body: unknown };

// 送られた本文を記録し、本文に応じた応答を返すモック
function mockFetch(
  respond: (body: Record<string, string[]>) => {
    status?: number;
    text: string;
  },
) {
  const sent: Sent[] = [];
  const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
    const body: unknown = JSON.parse(String(init?.body));
    sent.push({ url: String(url), init, body });
    const r = respond(body as Record<string, string[]>);
    return new Response(r.text, { status: r.status ?? 200 });
  });
  return { fn: fn as unknown as typeof fetch, mock: fn, sent };
}

const adv = (id: number | string, severity: string) => ({
  id,
  severity,
  title: "x",
});

describe("highAdvisories", () => {
  it("high と critical の id だけを文字列で集める", async () => {
    const { fn } = mockFetch(() => ({
      text: JSON.stringify({
        foo: [
          adv(1, "low"),
          adv(2, "moderate"),
          adv(3, "high"),
          adv("GHSA-x", "critical"),
        ],
      }),
    }));
    const r = await highAdvisories([{ name: "foo", version: "1.0.0" }], fn);
    expect(r).toEqual([
      { name: "foo", version: "1.0.0", ids: ["3", "GHSA-x"] },
    ]);
  });

  it("low・moderate だけの部品と、応答に無い部品は結果に含めない", async () => {
    const { fn } = mockFetch(() => ({
      text: JSON.stringify({ a: [adv(1, "low")] }),
    }));
    const r = await highAdvisories(
      [
        { name: "a", version: "1.0.0" },
        { name: "b", version: "1.0.0" },
      ],
      fn,
    );
    expect(r).toEqual([]);
  });

  it("空の入力は fetch を呼ばず空配列を返す", async () => {
    const { fn, mock } = mockFetch(() => ({ text: "{}" }));
    expect(await highAdvisories([], fn)).toEqual([]);
    expect(mock).not.toHaveBeenCalled();
  });

  it("空の結果なら空配列を返す", async () => {
    const { fn } = mockFetch(() => ({ text: "{}" }));
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], fn),
    ).toEqual([]);
  });

  it("固定の URL に POST し、本文は { 名前: [版] } で、redirect と timeout を付ける", async () => {
    const { fn, sent } = mockFetch(() => ({ text: "{}" }));
    await highAdvisories(
      [
        { name: "foo", version: "1.0.0" },
        { name: "@s/bar", version: "2.0.0-beta.1" },
      ],
      fn,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(
      "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk",
    );
    expect(sent[0]?.init?.method).toBe("POST");
    expect(sent[0]?.init?.redirect).toBe("error");
    expect(sent[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(sent[0]?.init?.headers).get("content-type")).toBe(
      "application/json",
    );
    expect(sent[0]?.body).toEqual({
      foo: ["1.0.0"],
      "@s/bar": ["2.0.0-beta.1"],
    });
  });

  it("同じ名前の2つの版は別々の問い合わせになり、結果は送った版に対応する", async () => {
    const { fn, sent } = mockFetch((body) => {
      const v = body.foo?.[0];
      return {
        text: JSON.stringify({
          foo: v === "2.0.0" ? [adv(9, "high")] : [adv(1, "low")],
        }),
      };
    });
    const r = await highAdvisories(
      [
        { name: "foo", version: "1.0.0" },
        { name: "bar", version: "1.0.0" },
        { name: "foo", version: "2.0.0" },
      ],
      fn,
    );
    expect(sent).toHaveLength(2);
    for (const s of sent) {
      const body = s.body as Record<string, string[]>;
      for (const vs of Object.values(body)) expect(vs).toHaveLength(1);
    }
    expect(sent.flatMap((s) => Object.keys(s.body as object)).sort()).toEqual([
      "bar",
      "foo",
      "foo",
    ]);
    expect(r).toEqual([{ name: "foo", version: "2.0.0", ids: ["9"] }]);
  });

  it("結果は入力の順に並ぶ", async () => {
    const { fn } = mockFetch(() => ({
      text: JSON.stringify({
        a: [adv(1, "high")],
        b: [adv(2, "critical")],
      }),
    }));
    const r = await highAdvisories(
      [
        { name: "b", version: "1.0.0" },
        { name: "a", version: "1.0.0" },
      ],
      fn,
    );
    expect(r).toEqual([
      { name: "b", version: "1.0.0", ids: ["2"] },
      { name: "a", version: "1.0.0", ids: ["1"] },
    ]);
  });

  it("名前が regex に合わなければ error を返し fetch を呼ばない", async () => {
    const { fn, mock } = mockFetch(() => ({ text: "{}" }));
    const r = await highAdvisories(
      [{ name: "Bad Name", version: "1.0.0" }],
      fn,
    );
    expect(r).toHaveProperty("error");
    expect(mock).not.toHaveBeenCalled();
  });

  it("版が semver に合わなければ error を返し fetch を呼ばない", async () => {
    const { fn, mock } = mockFetch(() => ({ text: "{}" }));
    const r = await highAdvisories([{ name: "foo", version: "^1.0.0" }], fn);
    expect(r).toHaveProperty("error");
    expect(mock).not.toHaveBeenCalled();
  });

  it("API が 500 なら error を返す", async () => {
    const { fn } = mockFetch(() => ({ status: 500, text: "{}" }));
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], fn),
    ).toHaveProperty("error");
  });

  it("壊れた JSON なら error を返す", async () => {
    const { fn } = mockFetch(() => ({ text: "not json" }));
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], fn),
    ).toHaveProperty("error");
  });

  it("fetch が throw したら error を返す", async () => {
    const fn = (async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch;
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], fn),
    ).toHaveProperty("error");
  });

  it("本文がオブジェクトでなければ error を返す", async () => {
    const { fn } = mockFetch(() => ({ text: "[]" }));
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], fn),
    ).toHaveProperty("error");
  });

  it("未知の severity があれば error を返す", async () => {
    const { fn } = mockFetch(() => ({
      text: JSON.stringify({ foo: [adv(1, "severe")] }),
    }));
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], fn),
    ).toHaveProperty("error");
  });

  it("id が無い・オブジェクトでない advisory があれば error を返す", async () => {
    const noId = mockFetch(() => ({
      text: JSON.stringify({ foo: [{ severity: "high" }] }),
    }));
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], noId.fn),
    ).toHaveProperty("error");
    const notObj = mockFetch(() => ({ text: JSON.stringify({ foo: ["x"] }) }));
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], notObj.fn),
    ).toHaveProperty("error");
  });

  it("要求していない名前が応答にあれば error を返す", async () => {
    const { fn } = mockFetch(() => ({
      text: JSON.stringify({ evil: [adv(1, "low")] }),
    }));
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], fn),
    ).toHaveProperty("error");
  });

  it("応答の名前が Object の組み込みの名前（constructor など）でも、要求していなければ error", async () => {
    const { fn } = mockFetch(() => ({
      text: JSON.stringify({ constructor: [adv(1, "high")] }),
    }));
    expect(
      await highAdvisories([{ name: "foo", version: "1.0.0" }], fn),
    ).toHaveProperty("error");
  });

  it("constructor という名前の部品が応答に無ければ、組み込みの値を読まずに空として扱う", async () => {
    const { fn } = mockFetch(() => ({ text: "{}" }));
    expect(
      await highAdvisories([{ name: "constructor", version: "1.0.0" }], fn),
    ).toEqual([]);
  });
});
