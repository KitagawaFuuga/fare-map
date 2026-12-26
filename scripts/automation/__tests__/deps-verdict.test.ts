import { describe, expect, it } from "vitest";
import {
  EXPECTED_CHECKS,
  checkRunsState,
  decide,
  neutralizeProse,
  renderComment,
  usageOf,
} from "@/scripts/automation/deps-verdict";
import type {
  ActionFacts,
  ChecksState,
  NpmFacts,
} from "@/scripts/automation/deps-verdict";
import type { Change, LockEntry } from "@/scripts/automation/deps-lockfile";
import type { VersionInfo } from "@/scripts/automation/deps-registry";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const NOW = new Date("2026-12-05T00:00:00Z");
const DAY = 86_400_000;
const WF = ".github/workflows/ci.yml";

const entry = (
  name: string,
  version: string,
  o: Partial<LockEntry> = {},
): LockEntry => ({
  path: `node_modules/${name}`,
  name,
  version,
  resolved: `https://registry.npmjs.org/${name}/-/x-${version}.tgz`,
  integrity: "sha512-x",
  hasInstallScript: false,
  dev: false,
  optional: false,
  ...o,
});

const info = (o: Partial<VersionInfo> = {}): VersionInfo => ({
  publishedAt: new Date(NOW.getTime() - 20 * DAY),
  publisher: { name: "alice", trustedPublisherId: null },
  signatureOk: true,
  hasProvenance: true,
  repository: "https://github.com/foo/bar",
  ...o,
});

const hooks = { scripts: [] as string[], bindingGyp: false };

const npm = (name = "foo", o: Partial<NpmFacts> = {}): NpmFacts => {
  const change: Change = {
    path: `node_modules/${name}`,
    name,
    from: entry(name, "1.0.0"),
    to: entry(name, "1.0.1"),
  };
  return {
    change,
    fromInfo: info(),
    toInfo: info(),
    fromHooks: hooks,
    toHooks: hooks,
    advisories: [],
    ...o,
  };
};

const okChecks: ChecksState = { ok: true, failed: [], pending: [] };

const decideNpm = (facts: NpmFacts[], extra: Record<string, unknown> = {}) =>
  decide({
    sha: SHA,
    npm: facts,
    actions: [],
    problems: [],
    checks: okChecks,
    now: NOW,
    registryKeysOk: true,
    ...extra,
  });

const rowOf = (v: ReturnType<typeof decide>, check: string) =>
  v.rows.find((r) => r.check === check);

describe("decide", () => {
  it("全部そろっていれば pass で、reasons は空", () => {
    const v = decideNpm([npm()]);
    expect(v.pass).toBe(true);
    expect(v.reasons).toEqual([]);
    expect(v.sha).toBe(SHA);
  });

  it("まとめた PR で1部品が新しく増えただけでも pass は false で、reasons に部品名が出る", () => {
    const fresh = npm("newpkg", {
      change: {
        path: "node_modules/newpkg",
        name: "newpkg",
        from: null,
        to: entry("newpkg", "2.0.0"),
      },
      fromInfo: null,
      fromHooks: null,
    });
    const v = decideNpm([npm(), fresh]);
    expect(v.pass).toBe(false);
    expect(v.reasons.join("\n")).toContain("newpkg@2.0.0");
    const row = v.rows.find(
      (r) => r.subject === "newpkg@2.0.0" && r.check === "公開した人が同じ",
    );
    expect(row?.ok).toBe(false);
    expect(row?.detail).toBe("新しく増えた");
    expect(v.packages.find((p) => p.name === "newpkg")?.bump).toBe("new");
  });

  it("公開から13日は不合格、14日ちょうどは合格で、detail は日数の数値", () => {
    const at = (days: number) =>
      new Date(NOW.getTime() - days * DAY - 1000 * 60 * 60 * 23);
    const v13 = decideNpm([
      npm("foo", { toInfo: info({ publishedAt: at(13) }) }),
    ]);
    expect(rowOf(v13, "公開から14日")?.ok).toBe(false);
    expect(rowOf(v13, "公開から14日")?.detail).toBe("13日");
    const v14 = decideNpm([
      npm("foo", {
        toInfo: info({ publishedAt: new Date(NOW.getTime() - 14 * DAY) }),
      }),
    ]);
    expect(rowOf(v14, "公開から14日")?.ok).toBe(true);
    expect(rowOf(v14, "公開から14日")?.detail).toBe("14日");
    expect(v13.pass).toBe(false);
  });

  it("公開した人の name か trustedPublisherId が違えば不合格、両方同じなら合格", () => {
    const base = info();
    const other = (p: { name: string; trustedPublisherId: string | null }) =>
      decideNpm([
        npm("foo", { fromInfo: base, toInfo: info({ publisher: p }) }),
      ]);
    expect(
      rowOf(
        other({ name: "mallory", trustedPublisherId: null }),
        "公開した人が同じ",
      )?.ok,
    ).toBe(false);
    // trusted publishing への切り替えも不一致
    expect(
      rowOf(
        other({ name: "alice", trustedPublisherId: "gh:1" }),
        "公開した人が同じ",
      )?.ok,
    ).toBe(false);
    expect(
      rowOf(
        other({ name: "alice", trustedPublisherId: null }),
        "公開した人が同じ",
      )?.ok,
    ).toBe(true);
  });

  it("署名が合わなければ registry の署名が不合格", () => {
    const v = decideNpm([npm("foo", { toInfo: info({ signatureOk: false }) })]);
    expect(rowOf(v, "registry の署名")?.ok).toBe(false);
    expect(v.pass).toBe(false);
  });

  it("インストール時の動きは、スクリプト名か bindingGyp が増えたら不合格で、同じか減るなら合格", () => {
    const run = (from: typeof hooks, to: typeof hooks) =>
      rowOf(
        decideNpm([npm("foo", { fromHooks: from, toHooks: to })]),
        "インストール時の動きが増えていない",
      )?.ok;
    expect(run(hooks, { scripts: ["postinstall"], bindingGyp: false })).toBe(
      false,
    );
    expect(run(hooks, { scripts: [], bindingGyp: true })).toBe(false);
    expect(
      run(
        { scripts: ["install"], bindingGyp: false },
        { scripts: ["install", "postinstall"], bindingGyp: false },
      ),
    ).toBe(false);
    expect(
      run(
        { scripts: ["install"], bindingGyp: true },
        { scripts: ["install"], bindingGyp: true },
      ),
    ).toBe(true);
    expect(run({ scripts: ["install"], bindingGyp: true }, hooks)).toBe(true);
  });

  it("hasInstallScript が新しく true になれば hooks が同じでも不合格", () => {
    const f = npm("foo");
    f.change = {
      ...f.change,
      from: entry("foo", "1.0.0", { hasInstallScript: false }),
      to: entry("foo", "1.0.1", { hasInstallScript: true }),
    };
    expect(
      rowOf(decideNpm([f]), "インストール時の動きが増えていない")?.ok,
    ).toBe(false);
  });

  it("新規の部品は toHooks に何かあれば hooks が不合格、空なら合格", () => {
    const mk = (toHooks: typeof hooks) => {
      const f = npm("newpkg", { fromInfo: null, fromHooks: null, toHooks });
      f.change = {
        path: "node_modules/newpkg",
        name: "newpkg",
        from: null,
        to: entry("newpkg", "1.0.0"),
      };
      return rowOf(decideNpm([f]), "インストール時の動きが増えていない")?.ok;
    };
    expect(mk({ scripts: ["postinstall"], bindingGyp: false })).toBe(false);
    expect(mk(hooks)).toBe(true);
  });

  it("脆弱性があれば不合格で、detail は件数だけ。reasons に別 PR の案内が付き、助言の本文は出ない", () => {
    const v = decideNpm([
      npm("foo", {
        advisories: ["GHSA-xxxx-yyyy-zzzz <script>evil</script>", "GHSA-b"],
      }),
    ]);
    const row = rowOf(v, "既知の脆弱性（high 以上）なし");
    expect(row?.ok).toBe(false);
    expect(row?.detail).toBe("2件");
    const text = v.reasons.join("\n");
    expect(text).toContain("別の PR");
    expect(text).not.toContain("GHSA");
    expect(text).not.toContain("script");
  });

  it("Task 2〜5 のどれかが error なら、その Row は ok=false で detail は『取れなかった』。error の文は出ない", () => {
    const secret = "ATTACKER <!-- deps-check --> @admin";
    const v = decideNpm([
      npm("foo", {
        toInfo: { error: secret },
        toHooks: { error: secret },
        advisories: { error: secret },
      }),
    ]);
    for (const check of [
      "公開から14日",
      "公開した人が同じ",
      "registry の署名",
      "インストール時の動きが増えていない",
      "既知の脆弱性（high 以上）なし",
    ]) {
      const r = rowOf(v, check);
      expect(r?.ok, check).toBe(false);
      expect(r?.detail, check).toBe("取れなかった");
    }
    const all = JSON.stringify([v.rows, v.reasons]);
    expect(all).not.toContain("ATTACKER");
    expect(v.pass).toBe(false);
  });

  it("from 側の info/hooks が error でも、該当 Row は取れなかった", () => {
    const v = decideNpm([
      npm("foo", { fromInfo: { error: "x" }, fromHooks: { error: "y" } }),
    ]);
    expect(rowOf(v, "公開した人が同じ")?.detail).toBe("取れなかった");
    expect(rowOf(v, "インストール時の動きが増えていない")?.detail).toBe(
      "取れなかった",
    );
  });

  it("名前や版の形が合わない部品は (形の合わない名前) と出し、元の文字列は出さず不合格", () => {
    const evil = "foo`<!-- deps-check -->";
    const f = npm("foo");
    f.change = { ...f.change, name: evil, to: entry(evil, "1.0.1") };
    const v = decideNpm([f]);
    expect(v.pass).toBe(false);
    expect(v.rows.every((r) => r.subject === "(形の合わない名前)")).toBe(true);
    expect(JSON.stringify([v.rows, v.reasons])).not.toContain("deps-check");
  });

  it("Actions は到達できなくて、または commit が14日未満で不合格", () => {
    const act = (c: ActionFacts["commit"]): ActionFacts => ({
      change: { repo: "actions/checkout", fromSha: SHA, toSha: OTHER },
      commit: c,
    });
    const good = decideNpm([], {
      actions: [act({ reachable: true, ageDays: 30 })],
    });
    expect(good.pass).toBe(true);
    expect(rowOf(good, "既定のブランチからたどれる")?.ok).toBe(true);
    expect(
      rowOf(good, "commit から14日（commit の自己申告の日付）")?.detail,
    ).toBe("30日");
    const unreach = decideNpm([], {
      actions: [act({ reachable: false, ageDays: 30 })],
    });
    expect(unreach.pass).toBe(false);
    const young = decideNpm([], {
      actions: [act({ reachable: true, ageDays: 13 })],
    });
    expect(young.pass).toBe(false);
    const err = decideNpm([], { actions: [act({ error: "boom" })] });
    expect(rowOf(err, "既定のブランチからたどれる")?.detail).toBe(
      "取れなかった",
    );
    expect(err.pass).toBe(false);
  });

  it("問題や CI 未完了があれば pass は false。problems の本文は reasons に出ない", () => {
    const p = decideNpm([npm()], { problems: ["lockfile: evil @admin <b>"] });
    expect(p.pass).toBe(false);
    expect(p.reasons.join("\n")).not.toContain("evil");
    expect(p.reasons.length).toBeGreaterThan(0);
    const c = decideNpm([npm()], {
      checks: { ok: false, failed: [], pending: ["e2e"] },
    });
    expect(c.pass).toBe(false);
    expect(c.reasons.join("\n")).toContain("e2e");
  });

  it("registry の鍵が一覧と違えば、ほかが全部合格でも registry の行が不合格で pass は false", () => {
    const v = decideNpm([npm()], { registryKeysOk: false });
    expect(v.pass).toBe(false);
    expect(v.rows).toContainEqual({
      subject: "registry",
      check: "registry の鍵が一覧と同じ",
      ok: false,
      detail: "変わった",
    });
    expect(v.reasons).toContain(
      "registry: registry の鍵が一覧と同じ（変わった）",
    );
    // 鍵を取れなかったときは「変わった」ではなく「取れなかった」で不合格
    const unknown = decideNpm([npm()], { registryKeysOk: "unknown" });
    expect(unknown.pass).toBe(false);
    expect(unknown.rows).toContainEqual({
      subject: "registry",
      check: "registry の鍵が一覧と同じ",
      ok: false,
      detail: "取れなかった",
    });
    // 同じ、または渡さないときは行を足さず、pass のまま
    for (const extra of [{ registryKeysOk: true }, {}]) {
      const ok = decideNpm([npm()], extra);
      expect(ok.pass).toBe(true);
      expect(ok.rows.some((r) => r.subject === "registry")).toBe(false);
    }
  });

  it("変わった部品が無ければ pass は false で『変わった部品が見つからない』", () => {
    const v = decideNpm([]);
    expect(v.pass).toBe(false);
    expect(v.reasons).toContain("変わった部品が見つからない");
  });

  it("PackageLine は dev を to から、provenance と repository を toInfo から取り、error なら false と null", () => {
    const f = npm("foo", { toInfo: info({ hasProvenance: false }) });
    f.change = { ...f.change, to: entry("foo", "2.0.0", { dev: true }) };
    const [line] = decideNpm([f]).packages;
    expect(line).toEqual({
      name: "foo",
      from: "1.0.0",
      to: "2.0.0",
      dev: true,
      bump: "major",
      provenance: false,
      repository: "https://github.com/foo/bar",
    });
    const [e] = decideNpm([npm("foo", { toInfo: { error: "x" } })]).packages;
    expect(e?.provenance).toBe(false);
    expect(e?.repository).toBeNull();
  });
});

describe("checkRunsState", () => {
  const ciRuns = (...runs: Record<string, unknown>[]) => ({
    workflow_runs: runs,
  });
  const ciRun = (suite: number, o: Record<string, unknown> = {}) => ({
    id: suite * 10,
    path: WF,
    head_sha: SHA,
    check_suite_id: suite,
    ...o,
  });
  const cr = (
    name: string,
    suite: number,
    o: Record<string, unknown> = {},
  ) => ({
    id: 1,
    name,
    status: "completed",
    conclusion: "success",
    started_at: "2026-12-05T00:00:00Z",
    check_suite: { id: suite },
    app: { slug: "github-actions" },
    ...o,
  });
  const all = (suite: number, o: Record<string, unknown> = {}) =>
    EXPECTED_CHECKS.map((n, i) => cr(n, suite, { id: i + 1, ...o }));
  const run = (runs: unknown[], ci: unknown = ciRuns(ciRun(1))) =>
    checkRunsState({ check_runs: runs }, ci, SHA);

  it("全部 success なら ok", () => {
    expect(run(all(1))).toEqual({ ok: true, failed: [], pending: [] });
  });

  it("success 以外（failure・skipped・neutral）は failed、実行中は pending", () => {
    for (const conclusion of ["failure", "skipped", "neutral", "cancelled"]) {
      const s = run([...all(1).slice(1), cr("test", 1, { conclusion })]);
      expect(s.failed, conclusion).toEqual(["test"]);
      expect(s.ok).toBe(false);
    }
    const s = run([
      ...all(1).slice(1),
      cr("test", 1, { status: "in_progress", conclusion: null }),
    ]);
    expect(s.pending).toEqual(["test"]);
    expect(s.failed).toEqual([]);
    expect(s.ok).toBe(false);
  });

  it("該当の check-run が無い名前は pending", () => {
    const s = run(all(1).filter((c) => c.name !== "lighthouse"));
    expect(s.pending).toEqual(["lighthouse"]);
  });

  it("別の app が出した check-run は数えない", () => {
    const s = run([
      ...all(1).slice(1),
      cr("test", 1, { app: { slug: "evil-app" } }),
    ]);
    expect(s.pending).toEqual(["test"]);
  });

  it("ci.yml 以外の run や、別の sha の run に属する check-run は数えない", () => {
    const other = ciRuns(
      ciRun(1, { path: ".github/workflows/evil.yml" }),
      ciRun(2, { head_sha: OTHER }),
    );
    const s = run(all(1), other);
    expect(s.ok).toBe(false);
    expect(s.pending).toEqual([...EXPECTED_CHECKS]);
    expect(run(all(2), other).pending).toEqual([...EXPECTED_CHECKS]);
  });

  it("push と pull_request の2組があれば、新しいほうで判定する", () => {
    const ci = ciRuns(ciRun(1), ciRun(2));
    const older = all(1, { started_at: "2026-12-05T00:00:00Z" });
    const newer = all(2, { started_at: "2026-12-05T01:00:00Z" });
    // 古い失敗と新しい成功は成功
    const a = run(
      [...older.map((c) => ({ ...c, conclusion: "failure" })), ...newer],
      ci,
    );
    expect(a.ok).toBe(true);
    // 古い成功と新しい失敗は failed
    const b = run(
      [...older, ...newer.map((c) => ({ ...c, conclusion: "failure" }))],
      ci,
    );
    expect(b.failed).toEqual([...EXPECTED_CHECKS]);
  });

  it("started_at が同じなら id が大きいほうを見る", () => {
    const ci = ciRuns(ciRun(1), ciRun(2));
    const s = run(
      [
        ...all(1).slice(1),
        cr("test", 1, { id: 100, conclusion: "failure" }),
        cr("test", 2, { id: 200, conclusion: "success" }),
      ],
      ci,
    );
    expect(s.ok).toBe(true);
  });

  it("EXPECTED_CHECKS に無い名前は無視する", () => {
    const s = run([...all(1), cr("deploy", 1, { conclusion: "failure" })]);
    expect(s.ok).toBe(true);
  });

  it("壊れた入力は何も見つからない扱いで全部 pending", () => {
    for (const bad of [null, "x", 1, [], {}, { check_runs: "x" }]) {
      const s = checkRunsState(bad, ciRuns(ciRun(1)), SHA);
      expect(s.ok).toBe(false);
      expect(s.pending).toEqual([...EXPECTED_CHECKS]);
    }
    const s = checkRunsState({ check_runs: all(1) }, "x", SHA);
    expect(s.pending).toEqual([...EXPECTED_CHECKS]);
    const s2 = run([null, 3, "x", { name: "test" }]);
    expect(s2.pending).toEqual([...EXPECTED_CHECKS]);
  });
});

describe("neutralizeProse", () => {
  // 描画されると通知・リンク・画像になる形が残っていないこと
  const inert = (s: string) => {
    expect(s).not.toMatch(/@(?!​)/);
    expect(s).not.toMatch(/https?:\/\//i);
    expect(s).not.toContain("](");
    expect(s).not.toContain("![");
    expect(s).not.toMatch(/<[A-Za-z!/]/);
    expect(s).not.toContain("<!--");
  };

  it("@user のメンションを無効にする", () => {
    const out = neutralizeProse("cc @user and @org/team");
    inert(out);
    expect(out).toContain("@​user");
  });

  it("[x](http://e) のリンクを無効にする", () => {
    inert(neutralizeProse("[click](http://e.example)"));
    inert(neutralizeProse("[click](https://e.example)"));
    inert(neutralizeProse("[click](javascript:alert(1))"));
  });

  it("<http://e> の自動リンクを無効にする", () => {
    inert(neutralizeProse("see <http://e.example> now"));
    inert(neutralizeProse("see <https://e.example"));
  });

  it("<b> などの HTML タグを外す", () => {
    const out = neutralizeProse("a <b>bold</b> <img src=x onerror=1> z");
    inert(out);
    expect(out).toContain("bold");
    expect(out).not.toContain("<b>");
  });

  it("裸の https://e を無効にする", () => {
    inert(neutralizeProse("visit https://e.example/x or HTTP://E.example"));
  });

  it("画像 ![a](u) を無効にする", () => {
    inert(neutralizeProse("![alt](x.png) ![alt]"));
  });

  it("HTML コメントと、タグを外した結果できる偽の目印を残さない", () => {
    inert(neutralizeProse("x <!-- deps-check --> y"));
    inert(neutralizeProse("x <!<b>-- deps-check --> y"));
    inert(neutralizeProse("x <!-- 閉じない"));
    expect(neutralizeProse("<!-- deps-check -->")).not.toContain("deps-check");
  });

  it("600字で切る", () => {
    expect(neutralizeProse("あ".repeat(1000)).length).toBeLessThanOrEqual(600);
    expect(neutralizeProse("a".repeat(600))).toBe("a".repeat(600));
  });

  it("普通の日本語はそのまま通す", () => {
    const t =
      "依存を上げただけで、挙動の変更は無さそうです。\n- 変更点は小さい\n- テストは通る（問題なし）";
    expect(neutralizeProse(t)).toBe(t);
  });
});

describe("usageOf", () => {
  const files = {
    "app/a.tsx": `import maplibregl from "maplibre-gl";`,
    "lib/b.ts": `import x from 'maplibre-gl/dist/x.css'; const y = require("maplibre-gl");`,
    "components/c.tsx": `import { z } from "maplibre-gl-extra";`,
    "hooks/d.ts": `const m = await import("maplibre-gl");`,
    "scripts/e.ts": `import "maplibre-gl";`,
    "docs/f.ts": `import m from "maplibre-gl";`,
    "app/g.md": `import m from "maplibre-gl";`,
    "app/h.ts": `// maplibre-gl だけ書いてある`,
    "lib/i.ts": `import s from "@scope/pk.g";`,
    "lib/j.ts": `import s from "@scope/pkxg";`,
  };

  it("maplibre-gl を探すとき maplibre-gl-extra に当たらず、各形式と対象ディレクトリだけ拾い、並びは名前順", () => {
    expect(usageOf(["maplibre-gl"], files)).toEqual({
      "maplibre-gl": ["app/a.tsx", "hooks/d.ts", "lib/b.ts", "scripts/e.ts"],
    });
  });

  it("スコープ付き名の . や / は正規表現として扱わない", () => {
    expect(usageOf(["@scope/pk.g"], files)).toEqual({
      "@scope/pk.g": ["lib/i.ts"],
    });
  });

  it("使われていない名前は空の配列", () => {
    expect(usageOf(["nothing"], files)).toEqual({ nothing: [] });
  });
});

describe("renderComment", () => {
  const verdictOf = (pass: boolean) => {
    const v = decideNpm([
      npm("foo", pass ? {} : { toInfo: info({ signatureOk: false }) }),
    ]);
    return v;
  };
  const opts = { pr: 42, prose: null, usage: {}, screensUrl: null };

  it("sha・match-head-commit・npmjs.com のリンク・目印・決まった文を含む", () => {
    const out = renderComment(verdictOf(true), opts);
    expect(out.startsWith("<!-- deps-check -->")).toBe(true);
    expect(out).toContain(
      `gh pr merge 42 --merge --admin --match-head-commit ${SHA}`,
    );
    expect(out).toContain("https://www.npmjs.com/package/foo/v/1.0.1");
    expect(out).toContain("main が進むと");
    expect(out).toContain("目安");
    expect(out).toContain("保証ではありません");
    expect(out).toContain("`foo`");
  });

  it("来歴の有無にかかわらず、リポジトリは『名乗っているリポジトリ（未確認）』と書き、来歴は別の事実として書く", () => {
    const withProv = renderComment(verdictOf(true), opts);
    expect(withProv).not.toContain("来歴で確かめた");
    expect(withProv).toContain(
      "名乗っているリポジトリ（未確認）: https://github.com/foo/bar",
    );
    expect(withProv).toContain("来歴あり（中身は未検証）");
    const noProv = renderComment(
      decideNpm([npm("foo", { toInfo: info({ hasProvenance: false }) })]),
      opts,
    );
    expect(noProv).toContain("名乗っているリポジトリ（未確認）");
    expect(noProv).toContain("来歴なし");
    expect(noProv).not.toContain("来歴あり");
  });

  it("形の合わない repository はリンクにしない", () => {
    for (const repository of [
      "https://github.com/foo/bar) [x](http://evil",
      "https://evil.example/foo/bar",
      "https://github.com/foo/..",
    ]) {
      const out = renderComment(
        decideNpm([npm("foo", { toInfo: info({ repository }) })]),
        opts,
      );
      expect(out).not.toContain("evil");
      expect(out).not.toContain("/..");
    }
  });

  it("不合格なら merge しない結論にして、理由を出す", () => {
    const out = renderComment(verdictOf(false), opts);
    expect(out).toContain("merge しない");
    expect(out).toContain("registry の署名");
    const good = renderComment(verdictOf(true), opts);
    expect(good).toContain("merge してよい");
  });

  it("registry の鍵が変わったときは、理由と表に registry と書き、形の合わない名前にしない", () => {
    const out = renderComment(
      decideNpm([npm()], { registryKeysOk: false }),
      opts,
    );
    expect(out).toContain("- registry: registry の鍵が一覧と同じ（変わった）");
    expect(out).toContain("| registry | registry の鍵が一覧と同じ | 不合格 |");
    expect(out).not.toContain("形の合わない名前");
  });

  it("本番に入る部品（dev == false）の有無を結論に書く", () => {
    const prod = renderComment(verdictOf(true), opts);
    expect(prod).toContain("本番に入る部品");
    const f = npm("foo");
    f.change = { ...f.change, to: entry("foo", "1.0.1", { dev: true }) };
    const dev = renderComment(decideNpm([f]), opts);
    expect(dev).toContain("本番に入る部品は無い");
  });

  it("Actions の commit 日付の行に自己申告であることを書く", () => {
    const v = decideNpm([], {
      actions: [
        {
          change: { repo: "actions/checkout", fromSha: SHA, toSha: OTHER },
          commit: { reachable: true, ageDays: 20 },
        },
      ],
    });
    const out = renderComment(v, opts);
    expect(out).toContain("commit の自己申告の日付");
    expect(out).toContain("`actions/checkout`");
    expect(out).toContain(`\`${OTHER}\``);
  });

  it("prose は neutralizeProse を通して入れる（呼ぶ側に任せない）", () => {
    const out = renderComment(verdictOf(true), {
      ...opts,
      prose: "ok @admin <!-- deps-check --> [x](http://e) <b>b</b>",
    });
    expect(out.match(/deps-check/g)?.length).toBe(1);
    expect(out).not.toContain("http://e");
    expect(out).not.toContain("](http");
    expect(out).not.toContain("@admin");
  });

  it("使っているファイルを code span で並べる。危ない文字を含むパスは出さない", () => {
    const out = renderComment(verdictOf(true), {
      ...opts,
      usage: { foo: ["app/a.tsx", "lib/`evil`|x.ts", "lib/\nnl.ts"] },
    });
    expect(out).toContain("`app/a.tsx`");
    expect(out).not.toContain("evil");
    expect(out).not.toContain("nl.ts");
  });

  it("screensUrl は決まった形だけ載せ、それ以外は載せない", () => {
    const good = "https://github.com/KitagawaFuuga/fare-map/actions/runs/123";
    expect(
      renderComment(verdictOf(true), { ...opts, screensUrl: good }),
    ).toContain(good);
    for (const bad of [
      good + ")",
      good + "/x",
      "https://evil.example/KitagawaFuuga/fare-map/actions/runs/1",
      "http://github.com/KitagawaFuuga/fare-map/actions/runs/1",
      good + "\n[x](http://e)",
    ]) {
      const out = renderComment(verdictOf(true), { ...opts, screensUrl: bad });
      expect(out).not.toContain("evil");
      expect(out).not.toContain("actions/runs");
    }
  });

  it("sha や pr の形が不正なら merge コマンドを出さない", () => {
    const v = { ...verdictOf(true), sha: "abc; rm -rf" };
    const out = renderComment(v, opts);
    expect(out).not.toContain("gh pr merge");
    expect(out).not.toContain("rm -rf");
    const out2 = renderComment(verdictOf(true), { ...opts, pr: -1 });
    expect(out2).not.toContain("gh pr merge");
  });

  it("形の合わない名前は出力に元の文字列を出さない", () => {
    const evil = "x`<!-- deps-check -->";
    const f = npm("foo");
    f.change = { ...f.change, name: evil, to: entry(evil, "1.0.1") };
    const out = renderComment(decideNpm([f]), opts);
    expect(out.match(/deps-check/g)?.length).toBe(1);
    expect(out).not.toContain(evil);
    expect(out).not.toContain("npmjs.com/package/x");
  });
});

describe("fix round 1", () => {
  const opts = { pr: 42, prose: null, usage: {}, screensUrl: null };
  const failing = () =>
    decideNpm([npm("foo", { toInfo: info({ signatureOk: false }) })]);
  const MERGE = `gh pr merge 42 --merge --admin --match-head-commit ${SHA}`;

  // 見出しが自分たちのもの1つだけで、prose が fence の中にあり、merge の枠が壊れていないこと
  const intact = (out: string, prose: string, pass: boolean) => {
    const m = /### AI の説明\n\n(`{3,})\n([\s\S]*?)\n\1\n/.exec(out);
    expect(m).not.toBeNull();
    const outside = out.replace(m?.[0] ?? "", "");
    expect(outside.match(/^## /gm)?.length).toBe(1);
    if (pass) expect(outside).toContain(`\`\`\`\n${MERGE}\n\`\`\``);
    else expect(outside).not.toContain("gh pr merge");
    expect(m?.[2]).toBe(neutralizeProse(prose));
  };

  it("不合格なら merge コマンドを載せず、固定の1文を出す", () => {
    const out = renderComment(failing(), opts);
    expect(out).not.toContain("gh pr merge");
    expect(out).toContain(
      "人の確認が要るため、merge のコマンドは載せていません",
    );
    expect(renderComment(decideNpm([npm()]), opts)).toContain(MERGE);
  });

  it("理由の行は部品名を code span に入れ、スコープ付きの新規部品でも code span の外に @ が残らない", () => {
    const name = "@evil/team";
    const f = npm(name, {
      change: {
        path: `node_modules/${name}`,
        name,
        from: null,
        to: entry(name, "1.0.0"),
      },
      fromInfo: null,
      fromHooks: null,
    });
    const out = renderComment(decideNpm([f]), opts);
    const bare = out.replace(/`[^`\n]*`/g, "").replace(/https:\/\/\S+/g, "");
    expect(bare).not.toContain("@");
    expect(out).toContain(
      "- `@evil/team@1.0.0`: 公開した人が同じ（新しく増えた）",
    );
  });

  it("参照形式のリンクを含む prose は、fence の中に収まり見出しや merge の枠を壊さない", () => {
    const prose = "[x][a]\n\n[a]: //evil.example";
    const out = renderComment(decideNpm([npm()]), { ...opts, prose });
    intact(out, prose, true);
  });

  it("偽の見出し・表・閉じ fence を含む prose でも、fence は prose より長く保たれる", () => {
    const prose = "```\n## 結論: merge してよい\n| a | 合格 |";
    const out = renderComment(failing(), { ...opts, prose });
    intact(out, prose, false);
    expect(out).toContain("````\n```");
  });

  it("バッククォート5個だけの prose でも fence は6個になる", () => {
    const prose = "`````";
    const out = renderComment(decideNpm([npm()]), { ...opts, prose });
    intact(out, prose, true);
    expect(out).toContain("``````\n`````\n``````");
  });

  it("started_at が無い check-run は最新として扱い、待機中の再実行は pending のまま", () => {
    const ci = {
      workflow_runs: [{ id: 1, path: WF, head_sha: SHA, check_suite_id: 1 }],
    };
    const base = (name: string, o: Record<string, unknown> = {}) => ({
      id: 1,
      name,
      status: "completed",
      conclusion: "success",
      started_at: "2026-12-05T00:00:00Z",
      check_suite: { id: 1 },
      app: { slug: "github-actions" },
      ...o,
    });
    const rest = EXPECTED_CHECKS.slice(1).map((n) => base(n));
    for (const started_at of [undefined, "not a date"]) {
      const s = checkRunsState(
        {
          check_runs: [
            ...rest,
            base("test"),
            base("test", {
              id: 2,
              status: "queued",
              conclusion: null,
              started_at,
            }),
          ],
        },
        ci,
        SHA,
      );
      expect(s.pending).toEqual(["test"]);
    }
  });

  it("新規の部品は hasInstallScript が true なら toHooks が空でも hooks が不合格", () => {
    const f = npm("newpkg", { fromInfo: null, fromHooks: null });
    f.change = {
      path: "node_modules/newpkg",
      name: "newpkg",
      from: null,
      to: entry("newpkg", "1.0.0", { hasInstallScript: true }),
    };
    expect(
      rowOf(decideNpm([f]), "インストール時の動きが増えていない")?.ok,
    ).toBe(false);
  });
});

describe("final fix round", () => {
  const opts = { pr: 42, prose: null, usage: {}, screensUrl: null };
  const action = (fromSha: string | null): ActionFacts => ({
    change: { repo: "actions/checkout", fromSha, toSha: OTHER },
    commit: { reachable: true, ageDays: 20 },
  });

  it("Actions の部品が新しく増えたときは『前の版がある』が不合格で、pass は false", () => {
    const v = decideNpm([], { actions: [action(null)] });
    expect(v.pass).toBe(false);
    expect(v.rows).toContainEqual({
      subject: "actions/checkout",
      check: "前の版がある",
      ok: false,
      detail: "新しく増えた",
    });
    const old = decideNpm([], { actions: [action(SHA)] });
    expect(old.pass).toBe(true);
    expect(old.rows.some((r) => r.check === "前の版がある")).toBe(false);
  });

  it("Actions の部品があれば決まった1文を出し、npm の部品が無ければ本番・開発の行を出さない", () => {
    const out = renderComment(decideNpm([], { actions: [action(SHA)] }), opts);
    expect(out).toContain(
      "Actions の部品は CI とデプロイのワークフローで動き、本番の秘密情報（デプロイの認証）に触れうる",
    );
    expect(out).not.toContain("本番に入る部品");
    const npmOnly = renderComment(decideNpm([npm()]), opts);
    expect(npmOnly).toContain("本番に入る部品");
    expect(npmOnly).not.toContain("Actions の部品は CI");
  });

  it("不合格のコメントにも判定した SHA を code span で書き、merge コマンドは出さない", () => {
    const out = renderComment(
      decideNpm([npm("foo", { toInfo: info({ signatureOk: false }) })]),
      opts,
    );
    expect(out).toContain(`\`${SHA}\``);
    expect(out).not.toContain("gh pr merge");
    const bad = renderComment(
      {
        ...decideNpm([npm("foo", { toInfo: info({ signatureOk: false }) })]),
        sha: "x`y",
      },
      opts,
    );
    expect(bad).not.toContain("x`y");
  });
});

describe("実際の PR で見つけた読みにくさ", () => {
  const opts = { pr: 42, prose: null, usage: {}, screensUrl: null };
  const publisherRow = (
    from: { name: string; trustedPublisherId: string | null },
    to: { name: string; trustedPublisherId: string | null },
  ) =>
    rowOf(
      decideNpm([
        npm("foo", {
          fromInfo: info({ publisher: from }),
          toInfo: info({ publisher: to }),
        }),
      ]),
      "公開した人が同じ",
    );

  it("公開した人が違えば、前後の名前を code span で書き、trusted publishing ならそう添える", () => {
    expect(
      publisherRow(
        { name: "paulirish", trustedPublisherId: null },
        { name: "hoten", trustedPublisherId: null },
      )?.detail,
    ).toBe("`paulirish` → `hoten`");
    expect(
      publisherRow(
        { name: "longlho", trustedPublisherId: null },
        { name: "GitHub Actions", trustedPublisherId: "gh:1" },
      )?.detail,
    ).toBe("`longlho` → `GitHub Actions`（trusted publishing）");
    expect(
      publisherRow(
        { name: "GitHub Actions", trustedPublisherId: "gh:1" },
        { name: "GitHub Actions", trustedPublisherId: "gh:2" },
      )?.detail,
    ).toBe("`GitHub Actions`（trusted publishing の設定が変わった）");
    // 同じなら従来どおり
    expect(
      publisherRow(
        { name: "alice", trustedPublisherId: null },
        { name: "alice", trustedPublisherId: null },
      )?.detail,
    ).toBe("同じ");
  });

  it("名前の形が合わなければ元の文字列を出さない", () => {
    for (const bad of ["x`y", "@everyone", "a|b", "a\nb", "", "a".repeat(80)]) {
      const r = publisherRow(
        { name: "alice", trustedPublisherId: null },
        { name: bad, trustedPublisherId: null },
      );
      expect(r?.ok).toBe(false);
      expect(r?.detail).toBe("`alice` → 名前の形が合わない");
      // 前の版の側が不正でも、同じ不正な名前どうしでも、元の文字列は出さない
      expect(
        publisherRow(
          { name: bad, trustedPublisherId: null },
          { name: "alice", trustedPublisherId: null },
        )?.detail,
      ).toBe("名前の形が合わない → `alice`");
      expect(
        publisherRow(
          { name: bad, trustedPublisherId: null },
          { name: bad, trustedPublisherId: "gh:1" },
        )?.detail,
      ).toBe("名前の形が合わない（trusted publishing の設定が変わった）");
    }
  });

  it("形の合わない名前の部品が複数あれば、まとめずにその数だけ行を出す", () => {
    const bad = (name: string): NpmFacts => {
      const f = npm("foo");
      return {
        ...f,
        change: { ...f.change, name, path: `node_modules/${name}` },
      };
    };
    const v = decideNpm([bad("A B"), bad("C D")]);
    expect(
      v.rows.filter((r) => r.subject === "(形の合わない名前)"),
    ).toHaveLength(2);
  });

  it("同じ名前・同じ前後の版が別の場所に入っていても、部品・判定・理由は1回だけ出す", () => {
    const twin = (path: string): NpmFacts => {
      const f = npm("yargs", { toInfo: info({ signatureOk: false }) });
      return { ...f, change: { ...f.change, path } };
    };
    const v = decideNpm([
      twin("node_modules/yargs"),
      twin("node_modules/x/node_modules/yargs"),
    ]);
    expect(v.packages).toHaveLength(1);
    expect(v.rows.filter((r) => r.check === "registry の署名")).toHaveLength(1);
    expect(v.reasons).toHaveLength(1);
  });

  it("版が違えば別の部品として残す", () => {
    const f = npm("yargs");
    const other: NpmFacts = {
      ...f,
      change: {
        path: "node_modules/x/node_modules/yargs",
        name: "yargs",
        from: entry("yargs", "2.0.0"),
        to: entry("yargs", "2.0.1"),
      },
    };
    expect(decideNpm([f, other]).packages).toHaveLength(2);
  });

  it("不合格のときは、判定の表に落ちた行だけを出し、合格の行は折りたたむ", () => {
    const v = decideNpm([
      npm("foo", { toInfo: info({ signatureOk: false }) }),
      npm("bar"),
    ]);
    const out = renderComment(v, opts);
    const head = out.slice(out.indexOf("### 判定"), out.indexOf("<details>"));
    expect(head).toContain("| `foo@1.0.1` | registry の署名 | 不合格 |");
    expect(head).not.toContain("| 合格 |");
    expect(head).not.toContain("`bar@1.0.1`");
    const okCount = v.rows.filter((r) => r.ok).length;
    expect(out).toContain(
      `<details>\n<summary>合格した確認（${okCount}件）</summary>\n\n| 対象 | 確認 | 結果 | 詳細 |`,
    );
    expect(out).toContain("| `bar@1.0.1` | registry の署名 | 合格 |");
    expect(out).toMatch(/\| 合格 \| [^\n]*\|\n\n<\/details>/);
  });

  it("合格のときは折りたたまず、表を全部出す", () => {
    const out = renderComment(decideNpm([npm("foo")]), opts);
    expect(out).not.toContain("<details>");
    expect(out).toContain("| `foo@1.0.1` | registry の署名 | 合格 |");
  });
});
