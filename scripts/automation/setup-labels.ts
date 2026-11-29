// 自動化のラベルを GitHub に作る（既にあれば色と説明を合わせる）。利用者が準備のときに1回だけ流す。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

type Label = { name: string; color: string; description: string };

function main(): void {
  const labels = JSON.parse(
    readFileSync(new URL("labels.json", import.meta.url), "utf8"),
  ) as Label[];
  for (const l of labels) {
    execFileSync(
      "gh",
      [
        "label",
        "create",
        l.name,
        "--color",
        l.color,
        "--description",
        l.description,
        "--force",
      ],
      { stdio: "inherit" },
    );
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
