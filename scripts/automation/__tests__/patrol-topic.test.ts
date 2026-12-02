import { describe, expect, it } from "vitest";
import {
  TOPICS,
  resolveTopic,
  topicFor,
} from "@/scripts/automation/patrol-topic";

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

describe("topicFor", () => {
  it("週ごとに観点が TOPICS の順に進み、7週で一周する", () => {
    const start = TOPICS.indexOf(topicFor(day("2026-11-30")));
    expect(topicFor(day("2026-12-07"))).toBe(
      TOPICS[(start + 1) % TOPICS.length],
    );
    expect(topicFor(day("2027-01-18"))).toBe(topicFor(day("2026-11-30")));
    expect(TOPICS).toHaveLength(7);
  });

  it("同じ週の月曜と日曜は同じ観点", () => {
    expect(topicFor(day("2026-11-30"))).toBe(topicFor(day("2026-12-06")));
  });
});

describe("resolveTopic", () => {
  it("定期実行の空の入力は今週の観点、知らない観点は throw", () => {
    const now = day("2026-11-30");
    expect(resolveTopic("", now)).toBe(topicFor(now));
    expect(resolveTopic(undefined, now)).toBe(topicFor(now));
    expect(resolveTopic("docs", now)).toBe("docs");
    expect(() => resolveTopic("speed", now)).toThrow();
  });
});
