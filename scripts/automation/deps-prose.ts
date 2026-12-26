// Dependabot の PR の資料に載せる、AI の説明文（--json-schema の structured_output）を読む。
// 形が崩れていたり、レビュー役が食い違い・言い過ぎを見つけたりしたら、説明文は載せず表だけにする。
import { pathToFileURL } from "node:url";

export const DEPS_PROSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary"],
  properties: { summary: { type: "string" } },
} as const;

export const DEPS_REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["consistent", "overclaims"],
  properties: {
    consistent: { type: "boolean" },
    overclaims: { type: "array", items: { type: "string" } },
  },
} as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasOnlyKeys(v: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(v).every((k) => keys.includes(k));
}

function writtenSummary(prose: unknown): string | null {
  if (!isRecord(prose) || !hasOnlyKeys(prose, ["summary"])) return null;
  if (typeof prose.summary !== "string" || prose.summary.trim() === "")
    return null;
  return prose.summary;
}

// 確認役の出力が形どおりでなければ "invalid"（動かなかった・壊れた）。形どおりなら通したか止めたか
function reviewOutcome(review: unknown): "ok" | "rejected" | "invalid" {
  if (!isRecord(review) || !hasOnlyKeys(review, ["consistent", "overclaims"]))
    return "invalid";
  const { consistent, overclaims } = review;
  if (typeof consistent !== "boolean" || !Array.isArray(overclaims))
    return "invalid";
  return consistent && overclaims.length === 0 ? "ok" : "rejected";
}

export function proseOrNull(prose: unknown, review: unknown): string | null {
  const summary = writtenSummary(prose);
  if (summary === null || reviewOutcome(review) !== "ok") return null;
  return summary;
}

// 載せなかった理由。資料に事実どおり1行で書くため、確認役が止めたのか動けなかったのかを分ける
export function proseDropReason(
  prose: unknown,
  review: unknown,
): "rejected" | "unreviewed" | "missing" | null {
  if (writtenSummary(prose) === null) return "missing";
  const outcome = reviewOutcome(review);
  if (outcome === "ok") return null;
  return outcome === "rejected" ? "rejected" : "unreviewed";
}

function main(): void {
  const which = process.argv[2];
  if (which === "--print-prose-schema") {
    process.stdout.write(`${JSON.stringify(DEPS_PROSE_SCHEMA)}\n`);
  } else if (which === "--print-review-schema") {
    process.stdout.write(`${JSON.stringify(DEPS_REVIEW_SCHEMA)}\n`);
  } else {
    process.stderr.write(
      "使い方: deps-prose.ts --print-prose-schema | --print-review-schema\n",
    );
    process.exitCode = 2;
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
