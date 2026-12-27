import { test, expect, type Page, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// アクセシビリティの自動検査（axe）。重さが serious・critical の違反があれば落とす。
// moderate・minor は落とさず、結果に添付して見えるようにする（0006 と同じく、
// 落とす基準は小さく始めて、直せたら上げる）。
// 自動検査で見つかるのは WCAG の一部だけ。キーボード操作や読み上げの確認の代わりにはならない。

// best-practice（見出しの順番など、WCAG の外の推奨）も含める。止めるかは WCAG と同じく重さで決める
const WCAG_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22aa",
  "best-practice",
];
const BLOCKING = new Set(["serious", "critical"]);

const EMPTY_STYLE = {
  version: 8,
  sources: {},
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#e8e8e8" } },
  ],
};

// 地図タイルは外部サービスなので差し替える（smoke.spec.ts と同じ）。
// 検査したいのは画面の DOM で、タイルの中身ではない。
async function stubTiles(page: Page): Promise<void> {
  await page.route("https://tiles.openfreemap.org/**", async (route) => {
    if (route.request().url().includes("/styles/")) {
      await route.fulfill({ json: EMPTY_STYLE });
      return;
    }
    await route.fulfill({ status: 204, body: "" });
  });
}

async function checkA11y(page: Page, testInfo: TestInfo, label: string) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();

  await testInfo.attach(`axe-${label}.json`, {
    body: JSON.stringify(results.violations, null, 2),
    contentType: "application/json",
  });

  const summary = (v: (typeof results.violations)[number]) =>
    `${v.impact} ${v.id}: ${v.help} (${v.nodes.length}箇所: ${v.nodes
      .slice(0, 3)
      .map((n) => n.target.join(" "))
      .join(" / ")})`;

  for (const v of results.violations.filter(
    (v) => !BLOCKING.has(v.impact ?? ""),
  ))
    testInfo.annotations.push({ type: "a11y", description: summary(v) });

  const blocking = results.violations
    .filter((v) => BLOCKING.has(v.impact ?? ""))
    .map(summary);
  expect(blocking, `${label} の serious・critical の違反`).toEqual([]);
}

test("開いた直後の画面に、重いアクセシビリティの違反が無い", async ({
  page,
}, testInfo) => {
  await stubTiles(page);
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 30_000,
  });
  await checkA11y(page, testInfo, "initial");
});

test("検索結果を出した画面に、重いアクセシビリティの違反が無い", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "chromium",
    "検索の手順はデスクトップのサイドバーで組んでいる",
  );
  await stubTiles(page);
  await page.goto("/");

  const panel = page.locator("aside");
  await panel.getByPlaceholder("駅名を入力").fill("新宿");
  await panel.getByRole("button", { name: /^新宿/ }).first().click();
  await panel.locator('input[type="number"]').fill("500");
  await panel.getByRole("button", { name: "検索" }).click();
  await expect(panel.getByText(/\d+ 駅に到達可能/)).toBeVisible({
    timeout: 30_000,
  });

  await checkA11y(page, testInfo, "results");
});

// axe は役割や状態の「欠落」を見つけられない。入力補完として振る舞う欄が、読み上げにも
// 入力補完（combobox）として伝わり、候補が開いたことと、どの一覧を開いたかが分かることをここで確かめる
// （WCAG 4.1.2）。候補が出たことも、0件や失敗のときと同じく aria-live で伝える
test("出発駅の欄は combobox として、候補の開閉と候補が出たことが読み上げに伝わる", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "chromium",
    "検索の手順はデスクトップのサイドバーで組んでいる",
  );
  await stubTiles(page);
  await page.goto("/");

  const panel = page.locator("aside");
  const input = panel.getByRole("combobox", { name: "出発駅" });
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await expect(input).toHaveAttribute("aria-autocomplete", "list");

  await input.fill("新宿");
  await expect(input).toHaveAttribute("aria-expanded", "true");
  const listId = await input.getAttribute("aria-controls");
  expect(listId).toBeTruthy();
  const list = page.locator(`[id="${listId}"]`);
  await expect(
    list.getByRole("button", { name: /^新宿/ }).first(),
  ).toBeVisible();
  await expect(panel.locator('[aria-live="polite"]')).toHaveText(
    /候補が\d+件あります/,
  );

  await input.press("Escape");
  await expect(input).toHaveAttribute("aria-expanded", "false");
  // 閉じた後は入力欄の↓では選べないので、「下矢印キーで選べます」を残さない
  await expect(panel.locator('[aria-live="polite"]')).not.toHaveText(
    /下矢印キー/,
  );
});

test("出発駅の候補が0件のときは、一覧を開いたことにしない", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "chromium",
    "検索の手順はデスクトップのサイドバーで組んでいる",
  );
  await stubTiles(page);
  await page.route("**/api/stations?**", (route) =>
    route.fulfill({ json: { stations: [] } }),
  );
  await page.goto("/");

  const panel = page.locator("aside");
  const input = panel.getByRole("combobox", { name: "出発駅" });
  await input.fill("該当なし");
  await expect(panel.locator('[aria-live="polite"]')).toHaveText(
    "「該当なし」に当てはまる駅はありません",
  );
  await expect(input).toHaveAttribute("aria-expanded", "false");
});

test("無いページの案内に、重いアクセシビリティの違反が無い", async ({
  page,
}, testInfo) => {
  await page.goto("/no-such-page");
  await expect(
    page.getByRole("heading", { name: "ページが見つかりません" }),
  ).toBeVisible();
  await checkA11y(page, testInfo, "not-found");
});
