import { describe, expect, it } from "vitest";
import { boundsOf } from "@/lib/geo";

describe("boundsOf（tdd-evidence の試し）", () => {
  it("点が無ければ null を返す", () => {
    expect(boundsOf([])).toBeNull();
  });
});
