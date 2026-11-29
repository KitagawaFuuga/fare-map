import { describe, expect, it } from "vitest";
import { SITE_URL } from "@/lib/site";

describe("SITE_URL", () => {
  it("https のオリジンだけで、末尾にスラッシュもパスも付けない", () => {
    // og:image などはこの後ろに "/..." を足して組み立てる
    const url = new URL(SITE_URL);
    expect(url.protocol).toBe("https:");
    expect(url.origin).toBe(SITE_URL);
  });
});
