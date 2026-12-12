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

export function proseOrNull(prose: unknown, review: unknown): string | null {
  if (!isRecord(prose) || !hasOnlyKeys(prose, ["summary"])) return null;
  if (typeof prose.summary !== "string" || prose.summary.trim() === "")
    return null;
  if (!isRecord(review) || !hasOnlyKeys(review, ["consistent", "overclaims"]))
    return null;
  if (review.consistent !== true) return null;
  const { overclaims } = review;
  if (!Array.isArray(overclaims) || overclaims.length > 0) return null;
  return prose.summary;
}

// 載せなかった理由。書き手の文が形どおりにあったのに載せないなら、確認役が止めた（出力が無い・壊れているも含む）
export function proseDropReason(
  prose: unknown,
  review: unknown,
): "rejected" | "missing" | null {
  if (proseOrNull(prose, review) !== null) return null;
  const written =
    isRecord(prose) &&
    hasOnlyKeys(prose, ["summary"]) &&
    typeof prose.summary === "string" &&
    prose.summary.trim() !== "";
  return written ? "rejected" : "missing";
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
