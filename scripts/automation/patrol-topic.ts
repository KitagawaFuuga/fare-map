// 週1回の巡回で見る観点を、週ごとに順番に選ぶ。1回で全部は見ない（使用枠を抑え、Issue を絞るため）。
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// docs: DEVELOPMENT.md・README・コメントと実装のずれ、tests: テストの無い分岐・ミューテーションの生き残り
export type Topic =
  | "performance"
  | "design"
  | "dependencies"
  | "quality"
  | "practices"
  | "docs"
  | "tests";
export const TOPICS: readonly Topic[] = [
  "performance",
  "design",
  "dependencies",
  "quality",
  "practices",
  "docs",
  "tests",
];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// 週の区切りを月曜 00:00 UTC にそろえる起点
const EPOCH_MONDAY = Date.UTC(1970, 0, 5);

export function topicFor(date: Date): Topic {
  const week = Math.floor((date.getTime() - EPOCH_MONDAY) / WEEK_MS);
  const topic =
    TOPICS[((week % TOPICS.length) + TOPICS.length) % TOPICS.length];
  if (topic === undefined) throw new Error("観点を選べない");
  return topic;
}

function isTopic(s: string): s is Topic {
  return (TOPICS as readonly string[]).includes(s);
}

export function resolveTopic(arg: string | undefined, now: Date): Topic {
  if (arg === undefined || arg === "") return topicFor(now);
  if (!isTopic(arg))
    throw new Error(`知らない観点: ${arg}（${TOPICS.join(", ")}）`);
  return arg;
}

function main(): void {
  const topic = resolveTopic(process.argv[2], new Date());
  const out = process.env.GITHUB_OUTPUT;
  if (out !== undefined && out !== "") appendFileSync(out, `topic=${topic}\n`);
  process.stdout.write(`topic=${topic}\n`);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
