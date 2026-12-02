import { describe, expect, it } from "vitest";
import {
  closingRefs,
  parseGhJson,
  pickIssue,
  sameActor,
  type IssueInfo,
  type PrInfo,
} from "@/scripts/automation/pick-issue";

const OWNER = "KitagawaFuuga";
const SLUG = "fare-map-bot";
const R = "KitagawaFuuga/fare-map";
const opts = { owner: OWNER, appSlug: SLUG, repo: R, maxOpenAiPrs: 3 };

const issue = (
  number: number,
  author: string,
  labels: string[] = [],
  createdAt = `2026-11-${String(10 + number).padStart(2, "0")}T00:00:00Z`,
): IssueInfo => ({ number, author, labels, createdAt });

const pr = (
  number: number,
  author = `app/${SLUG}`,
  body = "Fixes #999",
  state: PrInfo["state"] = "OPEN",
): PrInfo => ({ number, author, body, state });

describe("sameActor", () => {
  it("app/<slug>・<slug>[bot] を app とみなし、所有者は owner、他人は null", () => {
    expect(sameActor(`app/${SLUG}`, OWNER, SLUG)).toBe("app");
    expect(sameActor(`${SLUG}[bot]`, OWNER, SLUG)).toBe("app");
    expect(sameActor(OWNER, OWNER, SLUG)).toBe("owner");
    expect(sameActor("stranger", OWNER, SLUG)).toBeNull();
    expect(sameActor("app/dependabot", OWNER, SLUG)).toBeNull();
  });

  it("slug と同じ名前の人のアカウントは App とみなさない（人の login には / や [ が無い）", () => {
    expect(sameActor(SLUG, OWNER, SLUG)).toBeNull();
  });
});

describe("closingRefs", () => {
  it("閉じるキーワードの #n を拾い、#123 を #12 と取り違えない", () => {
    expect(closingRefs("Fixed #12 and resolves #3", R)).toEqual([12, 3]);
    expect(closingRefs("Fixes #123", R)).toEqual([123]);
    expect(closingRefs("see #12", R)).toEqual([]);
  });

  it("同じリポジトリの owner/repo#n と Issue の URL を拾い、別のリポジトリは拾わない", () => {
    expect(
      closingRefs(
        "Fixes KitagawaFuuga/fare-map#7 and closes https://github.com/KitagawaFuuga/fare-map/issues/8, fixes other/repo#9",
        R,
      ),
    ).toEqual([7, 8]);
  });
});

describe("pickIssue", () => {
  it("所有者以外が起票した Issue は優先度が高くても選ばない", () => {
    const r = pickIssue(
      [
        issue(1, "stranger", ["priority:high"]),
        issue(2, OWNER, ["priority:low"]),
      ],
      [],
      opts,
    );
    expect(r).toMatchObject({ kind: "pick", issue: 2 });
  });

  it("App の開いている PR が3本なら休み、2本なら選ぶ", () => {
    expect(
      pickIssue([issue(1, OWNER)], [pr(10), pr(11), pr(12)], opts).kind,
    ).toBe("skip");
    expect(pickIssue([issue(1, OWNER)], [pr(10), pr(11)], opts).kind).toBe(
      "pick",
    );
  });

  it("所有者の開いている PR が Fixes #2 で指す Issue は選ばない", () => {
    const r = pickIssue([issue(2, OWNER)], [pr(20, OWNER, "Fixes #2")], opts);
    expect(r.kind).toBe("skip");
  });

  it("他人の PR が Fixes #2 と書いても #2 は塞がれない", () => {
    const r = pickIssue(
      [issue(2, OWNER)],
      [pr(20, "stranger", "Fixes #2")],
      opts,
    );
    expect(r).toMatchObject({ kind: "pick", issue: 2 });
  });

  it("merge されずに閉じた App の PR が指す Issue は選ばず staleIssues に入れる", () => {
    const r = pickIssue(
      [issue(3, OWNER)],
      [pr(30, `app/${SLUG}`, "Fixes #3", "CLOSED")],
      opts,
    );
    expect(r.kind).toBe("skip");
    expect(r.staleIssues).toEqual([3]);
  });

  it("閉じた App の PR が指す Issue でも auto:next が付いていれば選ぶ", () => {
    const r = pickIssue(
      [issue(3, OWNER, ["auto:next"])],
      [pr(30, `app/${SLUG}`, "Fixes #3", "CLOSED")],
      opts,
    );
    expect(r).toMatchObject({ kind: "pick", issue: 3, staleIssues: [] });
  });

  it("auto:next を最優先にし、同じ優先度なら古い順に選ぶ", () => {
    const issues = [
      issue(1, OWNER, ["priority:high"]),
      issue(2, OWNER, ["auto:next", "priority:low"]),
    ];
    expect(pickIssue(issues, [], opts)).toMatchObject({ issue: 2 });

    const sameRank = [
      issue(5, OWNER, ["priority:medium"], "2026-11-20T00:00:00Z"),
      issue(6, OWNER, ["priority:medium"], "2026-11-01T00:00:00Z"),
    ];
    expect(pickIssue(sameRank, [], opts)).toMatchObject({ issue: 6 });
  });

  it("priority:high → medium → low → なし の順に選ぶ", () => {
    const issues = [
      issue(1, OWNER, []),
      issue(2, OWNER, ["priority:low"]),
      issue(3, OWNER, ["priority:medium"]),
    ];
    expect(pickIssue(issues, [], opts)).toMatchObject({ issue: 3 });
  });

  it("needs-human・wontfix・question が付いた Issue は選ばない", () => {
    for (const label of ["needs-human", "wontfix", "question"]) {
      expect(pickIssue([issue(1, OWNER, [label])], [], opts).kind).toBe("skip");
    }
  });

  it("App が起票した Issue も選ぶ", () => {
    expect(pickIssue([issue(4, `app/${SLUG}`)], [], opts)).toMatchObject({
      kind: "pick",
      issue: 4,
    });
  });
});

describe("parseGhJson", () => {
  it("gh の生の形（author.login、labels[].name）を読む", () => {
    const raw = JSON.stringify({
      issues: [
        {
          number: 1,
          author: { login: OWNER, is_bot: false },
          labels: [{ name: "priority:high" }],
          createdAt: "2026-11-01T00:00:00Z",
        },
      ],
      prs: [
        {
          number: 9,
          author: { login: `app/${SLUG}`, is_bot: true },
          body: "x",
          state: "OPEN",
        },
      ],
    });
    expect(parseGhJson(raw)).toEqual({
      issues: [
        {
          number: 1,
          author: OWNER,
          labels: ["priority:high"],
          createdAt: "2026-11-01T00:00:00Z",
        },
      ],
      prs: [{ number: 9, author: `app/${SLUG}`, body: "x", state: "OPEN" }],
    });
  });

  it("author が文字列など形の違う JSON は throw する", () => {
    expect(() =>
      parseGhJson(
        JSON.stringify({
          issues: [{ number: 1, author: OWNER, labels: [], createdAt: "x" }],
          prs: [],
        }),
      ),
    ).toThrow();
    expect(() => parseGhJson('{"issues":[{"number":"1"}],"prs":[]}')).toThrow();
  });

  it("PR の本文が null（空の PR）でも空文字として読む", () => {
    const raw = JSON.stringify({
      issues: [],
      prs: [
        { number: 9, author: { login: OWNER }, body: null, state: "MERGED" },
      ],
    });
    expect(parseGhJson(raw).prs[0]?.body).toBe("");
  });
});

describe("auto:next で人に回した Issue を戻す", () => {
  it("needs-human と auto:next が両方付いていれば選ぶ（案内どおり auto:next だけで戻せる）", () => {
    const r = pickIssue(
      [issue(8, OWNER, ["needs-human", "auto:next"])],
      [pr(30, `app/${SLUG}`, "Fixes #8", "CLOSED")],
      opts,
    );
    expect(r).toMatchObject({ kind: "pick", issue: 8, staleIssues: [] });
  });

  it("wontfix は auto:next が付いていても選ばない", () => {
    expect(
      pickIssue([issue(9, OWNER, ["wontfix", "auto:next"])], [], opts).kind,
    ).toBe("skip");
  });
});
