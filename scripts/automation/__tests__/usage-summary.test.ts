import { describe, expect, it } from "vitest";
import { usageRow } from "@/scripts/automation/usage-summary";

describe("usageRow", () => {
  it("最後の result からターン数とトークン数を表の1行にする", () => {
    const messages = [
      { type: "system", subtype: "init" },
      { type: "assistant", message: { content: [] } },
      {
        type: "result",
        subtype: "success",
        num_turns: 12,
        duration_ms: 95_000,
        usage: {
          input_tokens: 1200,
          output_tokens: 3400,
          cache_read_input_tokens: 50_000,
          cache_creation_input_tokens: 8000,
        },
      },
    ];
    expect(usageRow("fix", messages)).toBe(
      "| fix | success | 12 | 1,200 | 3,400 | 50,000 | 8,000 | 95 |",
    );
  });

  it("result が無い・形の違う記録は、読めなかったと書く", () => {
    expect(usageRow("review1", [])).toBe(
      "| review1 | 記録なし | - | - | - | - | - | - |",
    );
    expect(usageRow("review1", null)).toBe(
      "| review1 | 記録なし | - | - | - | - | - | - |",
    );
  });
});
