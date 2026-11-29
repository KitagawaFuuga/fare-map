# 開発の自動化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 週1回の巡回で問題を Issue に起票し、毎晩1件を「修正 → PR → 別の AI のレビュー（最大2往復）→ merge 待ち」まで進める GitHub Actions を fare-map に入れる。

**Architecture:** 判断の決まった部分（どの Issue を選ぶか、誰の書き込みを信用するか、レビュー結果で次に何をするか）は TypeScript の小さなスクリプトにしてテストで固め、
Claude（`anthropics/claude-code-action`、サブスクの OAuth トークン）には調査・修正・レビューだけを任せる。push と PR は GitHub App のトークンで行い、必須チェックを動かす。
Project の状態は Project の組み込みの自動化とラベルで表す（個人所有の Project は App で操作できると確認できなかったため。classic PAT は足さない）。

**Tech Stack:** GitHub Actions、`anthropics/claude-code-action` v1.0.276、`actions/create-github-app-token` v3.3.0、Node 24（.ts をそのまま実行）、vitest、`gh` CLI。

**Spec:** `docs/superpowers/specs/2026-11-29-dev-automation-design.md`

## Global Constraints

- 費用: Claude は `CLAUDE_CODE_OAUTH_TOKEN`（Pro のサブスク）だけ。`anthropic_api_key` は使わない。ランナーは `ubuntu-latest`（公開リポジトリで無料）。
- Action は既存と同じく SHA 固定＋版のコメント。公開から2週間以上たった版だけ:
  - `anthropics/claude-code-action@f3b070c88125d33dbae5653df5f143101d4ea9dc # v1.0.276`（2026-11-13）
  - `actions/create-github-app-token@64ab729a6294000f5aa4a4bc0b73d1f32bc45510 # v3.3.0`（2026-10-12）
  - checkout・setup-node は `ci.yml` と同じ SHA。
- 起動は `schedule` と `workflow_dispatch` だけ。`issues`・`issue_comment`・`pull_request*` では起動しない。
- 信用する書き込み: 作成者がリポジトリ所有者（`github.repository_owner`）か App のボット（`<app-slug>[bot]`）のものだけ。それ以外の本文・コメントは Claude に渡さない。
- AI はしない: merge、デプロイ、ブランチ・リソースの削除、Azure の操作、`.github/workflows/` の変更。
- シークレット名: `CLAUDE_CODE_OAUTH_TOKEN`、`AUTOMATION_APP_ID`、`AUTOMATION_APP_PRIVATE_KEY`。値はどこにも書かない。変数名: `AUTOMATION_APP_SLUG`（repository variable）。
- `permissions:` はジョブごとに最小。既定は `contents: read`。
- 数値: 未 merge の AI の PR が **3本**で修正を休む／レビューの往復 **最大2回**／1回の巡回の起票 **最大3件**（`workflow_dispatch` の入力で変えられる）／同じ Issue の失敗 **2回連続**で `needs-human`。
- スケジュール（JST）: 巡回 毎週土曜 02:00（`cron: "0 17 * * 5"`）、修正 毎日 03:30（`cron: "30 18 * * *"`）。既存の mutation（月曜 03:00）と重ねない。
- TS は strict、`any` 禁止（`unknown` で narrowing）。コメントは日本語、自明でないところだけ。コミットは Conventional Commits。

## Review Focus

1. 所有者以外が起票し、`priority:high` などのラベルを付けた Issue → 選ばれない（Task 1 のテスト）。
2. AI の未 merge の PR がちょうど3本 → 修正しない。2本なら修正する（Task 1 のテスト）。
3. 本文に `Fixes #12` と書いた開いている PR がある Issue #12 → 選ばれない。`Fixes #123` は #12 を塞がない（Task 1 のテスト）。
4. レビュー側の出力が壊れている・欠けている → `ready` にせず `needs-human`（Task 2 のテスト）。
5. Claude の実行が枠切れなどで失敗 → PR に `ready-to-merge` を付けず、Issue にコメントして止まる（Task 6 の手動確認）。

---

### Task 1: 修正する Issue を選ぶ

**Files:**
- Create: `scripts/automation/pick-issue.ts`
- Test: `scripts/automation/__tests__/pick-issue.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type IssueInfo = { number: number; author: string; labels: string[]; createdAt: string };
  export type PrInfo = { number: number; author: string; body: string; state: "OPEN" | "CLOSED" | "MERGED" };
  export type PickOptions = { owner: string; appBot: string; maxOpenAiPrs: number };
  export type PickResult =
    | { kind: "pick"; issue: number; staleIssues: number[] }
    | { kind: "skip"; reason: string; staleIssues: number[] };
  export function pickIssue(issues: IssueInfo[], prs: PrInfo[], opts: PickOptions): PickResult;
  export function parseGhJson(raw: string): { issues: IssueInfo[]; prs: PrInfo[] }; // gh の --json 出力2つを {issues, prs} にまとめた JSON。形が違えば throw
  ```
  CLI: `node scripts/automation/pick-issue.ts`。環境変数 `PICK_INPUT`（上の JSON のファイルパス）・`OWNER`・`APP_BOT`・`MAX_OPEN_AI_PRS` を読み、`$GITHUB_OUTPUT` に `issue=<n>`（無ければ空）・`stale=<カンマ区切り>`・`reason=<文>` を書く。

規則（この順）:
- 対象は作成者が `owner` か `appBot` の開いている Issue。`needs-human`・`wontfix`・`question` が付いたものは除く。
- `appBot` の `OPEN` の PR が `maxOpenAiPrs` 本以上なら skip。
- PR の本文の `(Fixes|Closes|Resolves) #n`（大文字小文字を問わず、`#n` の後ろが数字でない）で、`OPEN` の PR が指す Issue は除く。
- `appBot` の `CLOSED`（merge されていない）PR が指す Issue は除き、`staleIssues` に入れる（ワークフローが `needs-human` を付ける）。
- 並べ方: `auto:next` 付き → `priority:high` → `priority:medium` → `priority:low` → 優先度なし。同じなら `createdAt` が古い順。

- [ ] **Step 1: 失敗するテストを書く**（以下は1件ずつ赤を見てから実装する。Probity の対象外のパスだが同じ進め方にする）

```ts
const opts = { owner: "KitagawaFuuga", appBot: "fare-map-bot[bot]", maxOpenAiPrs: 3 };
it("所有者以外が起票した Issue は優先度が高くても選ばない", () => {
  const r = pickIssue([issue(1, "stranger", ["priority:high"]), issue(2, "KitagawaFuuga", ["priority:low"])], [], opts);
  expect(r).toMatchObject({ kind: "pick", issue: 2 });
});
it("AI の開いている PR が3本あれば修正を休み、2本なら選ぶ", () => {
  expect(pickIssue([issue(1, opts.owner)], [pr(10), pr(11), pr(12)], opts).kind).toBe("skip");
  expect(pickIssue([issue(1, opts.owner)], [pr(10), pr(11)], opts).kind).toBe("pick");
});
it("開いている PR が Fixes #12 で指す Issue は選ばず、#123 の PR は #12 を塞がない", () => { /* #12 だけの場合 skip、#123 の PR だけなら #12 を pick */ });
it("merge されずに閉じた AI の PR が指す Issue は選ばず staleIssues に入れる", () => {});
it("auto:next を最優先にし、同じ優先度なら古い順に選ぶ", () => {});
it("needs-human が付いた Issue は選ばない", () => {});
it("形の違う JSON は parseGhJson が throw する", () => { expect(() => parseGhJson('{"issues":[{"number":"1"}]}')).toThrow(); });
```
（`issue()`・`pr()` はテスト内の小さな組み立て関数。`pr()` の既定は作成者 `appBot`・`OPEN`・本文 `Fixes #999`）

- [ ] **Step 2:** `npx vitest run C:/Users/fuuga/source/repos/fare-map-automation/scripts/automation/__tests__/pick-issue.test.ts` → FAIL（モジュールが無い）
- [ ] **Step 3:** 上の Interfaces どおりに実装。`parseGhJson` は `unknown` から1項目ずつ narrowing する。
- [ ] **Step 4:** 同じコマンド → PASS。規則を1つわざと外して（作成者の検査を消す）落ちるのを見てから戻す（戻すのはバックアップから）。
- [ ] **Step 5:** `npm run typecheck && npm run lint` → エラー 0。コミット `feat: 自動修正で直す Issue を選ぶスクリプトを足す`

### Task 2: レビューの結果から次の動きを決める・巡回の観点を選ぶ

**Files:**
- Create: `scripts/automation/review-verdict.ts`、`scripts/automation/patrol-topic.ts`
- Test: `scripts/automation/__tests__/review-verdict.test.ts`、`scripts/automation/__tests__/patrol-topic.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // レビュー側 Claude の出力の形（Task 5 のプロンプトと Task 6 の --json-schema がこれを使う）
  export type Verdict = { verdict: "approve" | "changes"; findings: { severity: "important" | "minor"; summary: string }[] };
  export const VERDICT_JSON_SCHEMA: object; // 上の形の JSON Schema
  export type NextAction = "ready" | "fix" | "needs-human";
  export function nextAction(raw: unknown, round: number, maxRounds: number): NextAction;
  // CLI: VERDICT（JSON 文字列）・ROUND・MAX_ROUNDS を読み、$GITHUB_OUTPUT に action=<NextAction>

  export type Topic = "performance" | "design" | "dependencies" | "quality" | "practices";
  export const TOPICS: readonly Topic[]; // この順で回す
  export function topicFor(date: Date): Topic; // 1970-01-05（月曜）からの週数 % 5
  // CLI: 引数 [topic] があればそれ（TOPICS 以外なら exit 1）、無ければ topicFor(new Date())。$GITHUB_OUTPUT に topic=
  ```
- 規則: `important` が1件も無ければ `ready`（`verdict` が `changes` でも）。`important` があり `round < maxRounds` なら `fix`、`round >= maxRounds` なら `needs-human`。形が違う・`null`・文字列は `needs-human`。

- [ ] **Step 1: 失敗するテストを書く**

```ts
it("important が無ければ verdict が changes でも ready", () => {
  expect(nextAction({ verdict: "changes", findings: [{ severity: "minor", summary: "x" }] }, 1, 2)).toBe("ready");
});
it("important があり1往復目なら fix、2往復目なら needs-human", () => {});
it("壊れた出力・欠けた findings・null は ready にせず needs-human", () => {
  for (const raw of [null, "approve", { verdict: "approve" }, { verdict: "ok", findings: [] }]) expect(nextAction(raw, 1, 2)).toBe("needs-human");
});
it("週が変わるごとに観点が TOPICS の順に進み、5週で一周する", () => {
  expect(topicFor(new Date("2026-11-30T00:00:00Z"))).not.toBe(topicFor(new Date("2026-12-07T00:00:00Z")));
  expect(topicFor(new Date("2026-11-30T00:00:00Z"))).toBe(topicFor(new Date("2027-01-04T00:00:00Z")));
});
it("同じ週の月曜と日曜は同じ観点", () => {});
```

- [ ] **Step 2:** 2ファイルを vitest で流す → FAIL
- [ ] **Step 3:** 実装
- [ ] **Step 4:** PASS。`important` の検査を外して落ちるのを確認してから戻す。
- [ ] **Step 5:** typecheck・lint → 0。コミット `feat: レビューの結果と巡回の観点を決めるスクリプトを足す`

### Task 3: ラベル・テンプレート・利用者の準備手順

**Files:**
- Create: `scripts/automation/labels.json`、`scripts/automation/setup-labels.ts`、`.github/ISSUE_TEMPLATE/finding.md`、`.github/pull_request_template.md`、`docs/automation.md`
- Test: `scripts/automation/__tests__/labels.test.ts`

**Interfaces:**
- Produces: ラベル名（Task 1・5・6 が使う）
  - 優先度 `priority:high` / `priority:medium` / `priority:low`
  - 種類 `type:performance` / `type:design` / `type:dependencies` / `type:bug` / `type:improvement`（既存の `bug` `accessibility` `dependencies` は消さない）
  - 出どころ `source:ai` / `source:human`
  - 状態 `auto:next`（所有者が「次にやって」と付ける）、`auto:failed`、`needs-human`、`ready-to-merge`
- `setup-labels.ts`: `labels.json` を読み、`gh label create <name> --color --description --force` を順に呼ぶ（既存は更新）。

- [ ] **Step 1:** テスト: `labels.json` に Task 1・2 で使う名前（`needs-human` `auto:next` `priority:*` など）がすべてあり、色が6桁の16進、名前が重複しない。→ FAIL を見る
- [ ] **Step 2:** `labels.json`・`setup-labels.ts` を書く → PASS
- [ ] **Step 3:** テンプレートを書く。
  - Issue（`finding.md`）の見出し: 何が問題か／どこで見つけたか／根拠（数値・出典 URL。必須）／影響／優先度とその理由
  - PR の見出し: 対応する Issue（`Fixes #n`）／原因／直し方／選ばなかった案と理由／確かめ方と結果（前後の数字）／出典
- [ ] **Step 4:** `docs/automation.md` に、利用者がやること（下）と、止め方（Actions の画面でワークフローを無効にする）を書く。
  1. GitHub App を作る。権限: Contents・Pull requests・Issues を Read and write、Metadata を Read。Webhook は無効。fare-map にだけ入れる。
  2. シークレット `AUTOMATION_APP_ID`・`AUTOMATION_APP_PRIVATE_KEY`、変数 `AUTOMATION_APP_SLUG` を登録。
  3. 手元で `claude setup-token` → シークレット `CLAUDE_CODE_OAUTH_TOKEN`。
  4. `gh auth refresh -s project` のあと Project を作り、組み込みの自動化を画面で有効にする: リポジトリからの自動追加（`is:issue label:source:ai,source:human`）、Item closed → 完了、Pull request merged → 完了、Pull request linked to issue → PR レビュー中。列は 未着手／PR レビュー中／完了。merge 待ちは `ready-to-merge` で絞った表示で見る。
  5. `node scripts/automation/setup-labels.ts`（ラベルを作る。実行前に利用者に確認）。
  6. main の保護で、`ready-to-merge` 付きでも人の merge が要るのは変わらない（自動マージは off のまま）。
- [ ] **Step 5:** typecheck・lint・format:check → 0。コミット `feat: 自動化のラベル・テンプレート・準備手順を足す`

### Task 4: 調べ方とプロンプト

**Files:**
- Create: `.claude/automation/research.md`、`.claude/automation/patrol.md`、`.claude/automation/fix.md`、`.claude/automation/review.md`

**Interfaces:**
- Consumes: Task 2 の `Verdict` の形と `TOPICS`、Task 3 のラベル名とテンプレート
- Produces: Task 5・6 が `prompt:` に読み込むファイル。プレースホルダは `{{TOPIC}}`・`{{MAX_FINDINGS}}`・`{{ISSUE}}`・`{{PR}}`・`{{ROUND}}` だけ（ワークフローが `sed` ではなく Node で置き換える）。

内容:
- `research.md`: `~/.claude/skills/trusted-research/SKILL.md` の手順をリポジトリ用に写したもの。参照先は `~/.claude/knowledge/sources.md` から web・デザイン・依存・Claude Code の行を写す（Apple HIG・WCAG 2.2・Material Design の公式 URL を足す）。個人の記事は根拠にしない、版は公開から2週間以上、出典を本文に書く。
- `patrol.md`: 観点 `{{TOPIC}}` だけを見る。観点ごとの基準は設計書の表。既存の開いている Issue と重なるものは出さない。起票は根拠と出典を書けるものだけ、最大 `{{MAX_FINDINGS}}` 件、`finding.md` の見出しで、ラベルは `source:ai`・`type:*`・`priority:*`。所有者・App 以外の Issue は読まない（`gh issue list --author` で絞る）。
- `fix.md`: Issue `{{ISSUE}}` の本文と、所有者・App のコメントだけを読む。CLAUDE.md に従う（TDD、`docs/decisions`・`docs/ai-incidents.md`）。ブランチ `auto/issue-{{ISSUE}}`、PR はテンプレートの見出しで、ラベル `source:ai`。根拠が崩れたら直さず Issue にコメントして終える。2往復目は PR `{{PR}}` のレビューの指摘だけを直す。
- `review.md`: 読み取り専用。PR `{{PR}}` の差分を設計書の観点と CLAUDE.md で見る。`important` は「merge すると誤りが本番に出る・規則違反」に限る。出力は `Verdict` の形の JSON だけ。指摘は PR にレビューコメントとしても残す。

- [ ] **Step 1:** 4ファイルを書く。
- [ ] **Step 2:** 確認: `grep -o '{{[A-Z_]*}}' .claude/automation/*.md | sort -u` が上の5種類だけ。ラベル名がすべて `labels.json` にある（Task 3 のテストに `.claude/automation/*.md` 中の `` `priority:...` `` 等が `labels.json` にあることの検査を足し、赤→緑を見る）。
- [ ] **Step 3:** コミット `feat: 巡回・修正・レビューのプロンプトと調べ方を足す`

### Task 5: 週1回の巡回ワークフロー

**Files:**
- Create: `.github/workflows/auto-patrol.yml`、`scripts/automation/render-prompt.ts`
- Test: `scripts/automation/__tests__/render-prompt.test.ts`

**Interfaces:**
- Consumes: Task 2 の `topic` 出力、Task 4 の `patrol.md`
- Produces: `renderPrompt(template: string, values: Record<string, string>): string`（未知・未置換のプレースホルダが残れば throw）。CLI: `node scripts/automation/render-prompt.ts <file> KEY=VALUE...` を標準出力へ。Task 6 も使う。

- [ ] **Step 1:** テスト: 置き換え・置き換え漏れで throw・値に `{{X}}` を含んでも二重に置き換えない → FAIL → 実装 → PASS
- [ ] **Step 2:** `auto-patrol.yml` を書く。
  - `on: schedule (0 17 * * 5)` と `workflow_dispatch`（入力 `topic`、`max_findings` 既定 `3`）。`concurrency: auto-patrol`。
  - ジョブ `patrol`（`timeout-minutes: 45`）: checkout → setup-node 24 → `npm ci`（Probity を動かすため）→ `patrol-topic.ts` → App トークン（`create-github-app-token`、`app-id`・`private-key`）→ `render-prompt.ts` → `claude-code-action`（`claude_code_oauth_token`、`github_token: <App トークン>`、`prompt`、`claude_args: --allowedTools` で Read・Grep・Glob・WebFetch・WebSearch・`Bash(gh issue list:*)`・`Bash(gh issue create:*)`・`Bash(gh issue view:*)`・`Bash(npm run *)`・`Bash(npx lighthouse*)`。Edit・Write は渡さない）。
  - `permissions: contents: read`（書き込みは App トークンで行う）。
- [ ] **Step 3:** `npx --yes actionlint@<2週間以上前の版> .github/workflows/auto-patrol.yml` → 指摘 0（手元に無ければ VS Code の YAML 検査で代える）。
- [ ] **Step 4:** コミット `feat: 週1回の巡回で問題を Issue にするワークフローを足す`

### Task 6: 毎晩の修正とレビューのワークフロー

**Files:**
- Create: `.github/workflows/auto-fix.yml`

**Interfaces:**
- Consumes: Task 1（`issue`・`stale`）、Task 2（`action`、`VERDICT_JSON_SCHEMA`）、Task 4（`fix.md`・`review.md`）、Task 5（`render-prompt.ts`）

ジョブ（`concurrency: auto-fix`、`cancel-in-progress: false`）:
1. `pick`（`issues: write`、`pull-requests: read`）: `gh issue list --state open --json number,author,labels,createdAt` と `gh pr list --state all --limit 100 --json number,author,body,state` を1つの JSON にまとめ `pick-issue.ts`。`stale` の Issue に `needs-human` を付けてコメント。`reason` を要約欄に出す。
2. `fix`（`if: needs.pick.outputs.issue != ''`、`timeout-minutes: 60`）: App トークン → checkout（App トークン、`fetch-depth: 0`）→ setup-node 24 → `npm ci` → `render-prompt.ts fix.md ISSUE=… PR= ROUND=1` → `claude-code-action`（Edit・Write・Read・Grep・Glob・WebFetch・WebSearch・`Bash(git *)`・`Bash(gh pr create:*)`・`Bash(gh pr view:*)`・`Bash(gh issue comment:*)`・`Bash(npm *)`・`Bash(npx vitest*)`・`Bash(npx playwright*)`、`--disallowedTools` で `Bash(git push --force*)`・`Bash(git push -f*)`・`Bash(git branch -D*)`・`Bash(gh pr merge*)`）。App に Workflows 権限を付けないので `.github/workflows/` への push は GitHub 側で拒まれる。PR 番号を `gh pr list --head auto/issue-<n> --json number` で取り出力。
3. `review1`: App トークンで checkout（PR のブランチ）→ `claude-code-action`（Read・Grep・Glob・`Bash(gh pr diff:*)`・`Bash(gh pr view:*)`・`Bash(gh pr review:*)` のみ、`claude_args` に `--json-schema '<VERDICT_JSON_SCHEMA>'`）→ 出力 `structured_output` を `review-verdict.ts`（`ROUND=1 MAX_ROUNDS=2`）。
   - 実装前に v1.0.276 の `action.yml` で `structured_output` 出力と `--json-schema` が使えるか確かめる。使えなければ、レビュー側に Write を `review-verdict.json` 1ファイルだけ許し（`--allowedTools "Write(review-verdict.json)"`）、それを読む。
4. `fix2`（`if: action == 'fix'`）: `fix.md` を `ROUND=2 PR=<n>` で。
5. `review2`（`if: fix2 が動いた`）: `ROUND=2`。
6. `finalize`（`if: always() && needs.pick.outputs.issue != ''`、`issues: write`、`pull-requests: write`）:
   - 最後の `action` が `ready` → PR に `ready-to-merge`、Issue の `auto:failed` を外す。
   - `needs-human` → PR と Issue に `needs-human` とコメント（理由と実行の URL）。
   - `fix`・`review*` のどれかが失敗・取り消し → `ready-to-merge` は付けない。Issue に `auto:failed` が既にあれば `needs-human`、無ければ `auto:failed`。コメントに実行の URL。

- [ ] **Step 1:** `auto-fix.yml` を書く。
- [ ] **Step 2:** actionlint → 0。`if:` の条件を表にして（失敗・取り消し・skip の各組み合わせで finalize が何をするか）PR の説明に載せる。
- [ ] **Step 3:** コミット `feat: 毎晩1件を修正してレビューまで進めるワークフローを足す`

### Task 7: 記録と動作確認

**Files:**
- Create: `docs/decisions/0009-automated-development.md`
- Modify: `docs/DEVELOPMENT.md`（自動化の節を足し `docs/automation.md` へリンク）

- [ ] **Step 1:** 決定の記録（書式は `docs/decisions/README.md`）。選択肢: GitHub Actions＋OAuth／クラウド定期実行／API キー。決めた人: 実行基盤・自動修正・GitHub App はユーザー、Project をラベルと組み込みの自動化で表す判断は AI。
- [ ] **Step 2:** `npm test`・`npm run typecheck`・`npm run lint`・`npm run format:check` → すべて通る（出力の末尾を確認）。
- [ ] **Step 3:** コミット `docs: 開発の自動化の決定と手順を記録する`。push して PR（説明に背景・目的・Task 6 の条件表）。
- [ ] **Step 4（利用者の準備のあと）:** `workflow_dispatch` はワークフローが main にある必要があるので、merge の後に行う。`docs/automation.md` の 1〜5 が済んだら、`gh workflow run auto-patrol.yml -f topic=dependencies -f max_findings=1` と `gh workflow run auto-fix.yml` を1回ずつ流し、起票・PR・レビュー・ラベルを目で確かめる。失敗時の動き（Review Focus 5）は、`CLAUDE_CODE_OAUTH_TOKEN` を一時的に空にした別の実行ではなく、ログで `finalize` の分岐を確かめる（シークレットは触らない）。
- [ ] **Step 5:** 修正の実行ログで Probity（`.claude/settings.json` の PreToolUse）が動いたかを確かめる。動いていなければ、`fix.md` に「`lib/` `app/` `components/` `hooks/` を変える必要があると分かったら直さず `needs-human` を付けて終える」を足す PR を出す（設計書の決まり）。merge はどれも利用者が押す（merge ＝ デプロイ）。
