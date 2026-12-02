// screens.spec.ts 専用の Playwright の設定。E2E（playwright.config.ts）とは分け、自動修正の verify ジョブだけで使う。
import { defineConfig, devices } from "@playwright/test";

const PORT = 3200;

export default defineConfig({
  testDir: ".",
  testMatch: "screens.spec.ts",
  reporter: "line",
  use: { baseURL: `http://127.0.0.1:${PORT}`, ...devices["Desktop Chrome"] },
  webServer: {
    command: `npm run build && npx next start -p ${PORT}`,
    // webServer は設定ファイルのあるフォルダで動くので、リポジトリの直下に戻す
    cwd: "../..",
    env: { RATE_LIMIT_CAPACITY: "1000" },
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 300_000,
  },
});
