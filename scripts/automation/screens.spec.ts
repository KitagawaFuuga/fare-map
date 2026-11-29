// 自動修正の PR に付ける、変更前と変更後のスクリーンショット（docs/automation.md）。
// 合否は見ない。撮るだけで、保存先は SCREENS_DIR。e2e/ に置くと CI とデプロイ前の E2E でも毎回走るので、ここに置く。
import { test, type Page } from "@playwright/test";

const dir = process.env.SCREENS_DIR ?? "test-results/screens";

// 地図タイルは外部から取るので、背景だけのスタイルに差し替える（e2e/smoke.spec.ts と同じ）
async function stubTiles(page: Page): Promise<void> {
  await page.route("https://tiles.openfreemap.org/**", async (route) => {
    if (route.request().url().includes("/styles/")) {
      await route.fulfill({
        json: {
          version: 8,
          sources: {},
          layers: [
            {
              id: "bg",
              type: "background",
              paint: { "background-color": "#e8e8e8" },
            },
          ],
        },
      });
      return;
    }
    await route.fulfill({ status: 204, body: "" });
  });
}

test("トップ（デスクトップ）", async ({ page }) => {
  await stubTiles(page);
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${dir}/top-desktop.png`, fullPage: true });
});

test("新宿から検索したあと（デスクトップ）", async ({ page }) => {
  await stubTiles(page);
  await page.goto("/");
  const panel = page.locator("aside");
  await panel.getByPlaceholder("駅名を入力").fill("新宿");
  await panel
    .getByRole("button", { name: /^新宿/ })
    .first()
    .click({ timeout: 15_000 });
  await panel.getByRole("button", { name: "検索", exact: true }).click();
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${dir}/search-desktop.png`, fullPage: true });
});

test.describe("スマホ幅", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("トップ（スマホ）", async ({ page }) => {
    await stubTiles(page);
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: `${dir}/top-mobile.png`, fullPage: true });
  });
});
