import type { NextRequest } from "next/server";
import { z } from "zod";
import { MAX_BUDGET, MIN_BUDGET } from "@/lib/budget";

// 運賃（route.ts）と徒歩ありの判定（walk/route.ts）で共有する入力検証。
// URL のクエリ文字列は必ず文字列で届くので z.coerce で数値化してから検証する。
// 上限はスライダーと同じ MAX_BUDGET。入力ミスや URL の手打ちで極端な予算が
// 渡された場合に、探索が始まる前に弾く（予算が大きいほど探索コストが跳ね上がる）。
export const querySchema = z.object({
  from: z.string().min(1),
  budget: z.coerce.number().int().min(MIN_BUDGET).max(MAX_BUDGET),
});

export const QUERY_ERROR = `from と budget(${MIN_BUDGET}〜${MAX_BUDGET}) を指定`;

// Next.js 15 で NextRequest.ip が削除されたので、プロキシのヘッダから取る。
// x-forwarded-for の先頭はクライアントが送った値がそのまま残るので偽れる。
// 配信先の Azure Container Apps では、信頼する前段のプロキシ（1段）が
// 末尾に接続元の IP を足すので、末尾を使う（出典は決定 0021）。
// 前段に CDN などを足すと全員が1つのバケットを共有するので、そのときはここも直す。
export function clientIp(req: NextRequest): string {
  const forwarded = req.headers
    .get("x-forwarded-for")
    ?.split(",")
    .at(-1)
    ?.trim();
  if (forwarded) return forwarded;
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}
