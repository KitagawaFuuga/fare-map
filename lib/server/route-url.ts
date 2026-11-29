import { z } from "zod";

const EKISPERT_ENDPOINT = "https://api.ekispert.jp/v1/json/search/course/light";

// 駅すぱあとが応答しないときに待つ上限。過ぎたら Google マップのリンクにする
// （利用者は押してから待っている。待たせ続けるより、別のリンクでも早く出すほうを取る）
export const ROUTE_URL_TIMEOUT_MS = 3000;

// 形が違えば safeParse が失敗し、Google マップにする
const ekispertResponseSchema = z.object({
  ResultSet: z.object({ ResourceURI: z.string() }),
});

function googleMapsUrl(fromName: string, toName: string): string {
  const p = new URLSearchParams({
    api: "1",
    origin: `${fromName}駅`,
    destination: `${toName}駅`,
    travelmode: "transit",
  });
  return `https://www.google.com/maps/dir/?${p.toString()}`;
}

// 外部 API から得た URL をクライアントの window.open() にそのまま渡すため、
// http/https スキームであることを確認してから使う（javascript: スキーム等の混入を防ぐ）
function isSafeHttpUrl(value: string): boolean {
  // Stryker disable next-line OptionalChaining: 外すと読めない URL で例外になるが、呼び出し側の catch でも Google マップになる
  const protocol = URL.parse(value)?.protocol;
  return protocol === "http:" || protocol === "https:";
}

// 乗換案内へのリンクを作る。駅すぱあと API キーが設定されていれば正確な経路 URL を
// 取りに行き、キー未設定・通信失敗・レスポンス不正のいずれでも Google マップの
// 経路検索 URL にフォールバックする（リンクが出ないより必ず何か出るほうを優先）。
export async function buildRouteUrl(
  fromName: string,
  toName: string,
): Promise<string> {
  const key = process.env.EKISPERT_API_KEY;
  if (!key) return googleMapsUrl(fromName, toName);
  // AbortSignal.timeout ではなく setTimeout で中断する（テストの偽のタイマーで進められる）
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ROUTE_URL_TIMEOUT_MS);
  try {
    const p = new URLSearchParams({ key, from: fromName, to: toName });
    const res = await fetch(`${EKISPERT_ENDPOINT}?${p.toString()}`, {
      signal: controller.signal,
    });
    if (!res.ok) return googleMapsUrl(fromName, toName);
    const body: unknown = await res.json();
    const parsed = ekispertResponseSchema.safeParse(body);
    if (parsed.success && isSafeHttpUrl(parsed.data.ResultSet.ResourceURI))
      return parsed.data.ResultSet.ResourceURI;
    return googleMapsUrl(fromName, toName);
  } catch {
    return googleMapsUrl(fromName, toName);
  } finally {
    clearTimeout(timer);
  }
}
