import { describe, expect, it } from "vitest";
import {
  ALLOWED_HOSTS,
  decide,
  isAllowedUrl,
} from "@/scripts/automation/webfetch-guard";

describe("isAllowedUrl", () => {
  it("一覧のホストだけ通し、似せたホスト・http・userinfo・ポートを止める", () => {
    expect(
      isAllowedUrl(
        "https://developer.apple.com/design/human-interface-guidelines",
      ),
    ).toBe(true);
    expect(isAllowedUrl("https://www.w3.org/TR/WCAG22/")).toBe(true);
    expect(isAllowedUrl("https://developer.apple.com.evil.example/")).toBe(
      false,
    );
    expect(isAllowedUrl("https://evil.developer.apple.com/")).toBe(false);
    expect(isAllowedUrl("http://web.dev/")).toBe(false);
    expect(isAllowedUrl("https://web.dev@evil.example/")).toBe(false);
    expect(isAllowedUrl("https://web.dev:8443/")).toBe(false);
    expect(isAllowedUrl("not a url")).toBe(false);
  });

  it("誰でも書ける npm のパッケージページは一覧に無い", () => {
    expect(ALLOWED_HOSTS).not.toContain("www.npmjs.com");
    expect(isAllowedUrl("https://www.npmjs.com/package/x")).toBe(false);
  });
});

describe("decide", () => {
  it("WebFetch の URL が一覧外なら止め、一覧内と他のツールは通す", () => {
    expect(
      decide({
        tool_name: "WebFetch",
        tool_input: { url: "https://evil.example/" },
      }).block,
    ).toBe(true);
    expect(
      decide({
        tool_name: "WebFetch",
        tool_input: { url: "https://react.dev/learn" },
      }).block,
    ).toBe(false);
    expect(
      decide({ tool_name: "Read", tool_input: { file_path: "a" } }).block,
    ).toBe(false);
  });

  it("形の違う入力の WebFetch は止める", () => {
    expect(decide({ tool_name: "WebFetch" }).block).toBe(true);
    expect(decide(null).block).toBe(true);
  });
});
