import { describe, expect, it } from "vitest";
import { ownPrs } from "@/scripts/automation/find-pr";

const OWNER = "KitagawaFuuga";
const SLUG = "fare-map-bot";
const BRANCH = "auto/issue-12";

const pr = (over: Record<string, unknown>) => ({
  number: 40,
  state: "OPEN",
  author: { login: `app/${SLUG}` },
  headRepositoryOwner: { login: OWNER },
  headRefName: BRANCH,
  ...over,
});

describe("ownPrs", () => {
  it("このリポジトリの App が出した、同じブランチの PR だけを数える", () => {
    expect(ownPrs([pr({})], OWNER, SLUG, BRANCH)).toEqual({
      open: 40,
      closed: 0,
    });
  });

  it("fork の同じ名前のブランチから外部の人が出した PR は、開いていても閉じていても数えない", () => {
    const fork = pr({
      number: 41,
      author: { login: "stranger" },
      headRepositoryOwner: { login: "stranger" },
    });
    expect(
      ownPrs(
        [fork, { ...fork, number: 42, state: "CLOSED" }],
        OWNER,
        SLUG,
        BRANCH,
      ),
    ).toEqual({
      open: null,
      closed: 0,
    });
  });

  it("fork から App の名前を名乗る PR（作成者は App でも head が fork）も数えない", () => {
    expect(
      ownPrs(
        [pr({ headRepositoryOwner: { login: "stranger" } })],
        OWNER,
        SLUG,
        BRANCH,
      ),
    ).toEqual({
      open: null,
      closed: 0,
    });
  });

  it("merge されずに閉じた自分の PR を数え、merge 済みは数えない", () => {
    expect(
      ownPrs(
        [
          pr({ number: 30, state: "CLOSED" }),
          pr({ number: 31, state: "MERGED" }),
        ],
        OWNER,
        SLUG,
        BRANCH,
      ),
    ).toEqual({ open: null, closed: 1 });
  });

  it("ブランチ名が違う PR は数えない", () => {
    expect(
      ownPrs([pr({ headRefName: "auto/issue-120" })], OWNER, SLUG, BRANCH),
    ).toEqual({
      open: null,
      closed: 0,
    });
  });

  it("形の違う入力は throw する", () => {
    expect(() => ownPrs([{ number: 1 }], OWNER, SLUG, BRANCH)).toThrow();
  });
});
