import { test, expect } from "@playwright/test";

// tdd-evidence の試し用。`/` が 200 を返すことだけを確かめる
test("トップページが 200 を返す", async ({ request }) => {
  const res = await request.get("/");
  expect(res.status()).toBe(200);
});
