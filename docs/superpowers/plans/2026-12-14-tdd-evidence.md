# 自動修正の TDD を赤→緑で確かめる Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 自動修正の PR がアプリの挙動を変えるとき、「変えたテストが直す前のコードで落ち、直した後で通る」ことを PR の CI が機械的に確かめ、CI の修正役からは Probity を外す。

**Architecture:** 判定は依存の無い1ファイルのスクリプト `scripts/automation/tdd-evidence.ts`（純粋な関数＋CLI）に置く。新しいワークフロー `tdd-evidence.yml`（`pull_request` だけ、`auto/` のブランチだけ）が base の版のスクリプトを写して動かす。自動修正（`auto-fix-round.yml`・`auto-fix.yml`）は Probity と `--tdd-guard` を外し、finalize が `tdd-evidence` を名前で待つ。

**Tech Stack:** Node 24（`node --no-warnings x.ts` で直接実行。型は消せる構文だけ）、Vitest、Playwright、GitHub Actions。

**Spec:** `docs/superpowers/specs/2026-12-14-tdd-evidence-design.md`

## Global Constraints

- 作業場所は worktree `C:\Users\fuuga\source\repos\fare-map-tdd`（ブランチ `ci/tdd-evidence`）。最初に `npm ci`
- `tdd-evidence.ts` は Node の組み込みだけを import する（ワークフローが base の版を1ファイルだけ `$RUNNER_TEMP` に写して動かすため）
- 実装に数えるディレクトリ: `lib/` `app/` `components/` `hooks/` `data/` `public/`（この順の定数 `IMPL_DIRS`）
- 単体テスト: `/(^|\/)__tests__\/.*\.test\.ts$/`。画面のテスト: `/^e2e\/.*\.spec\.ts$/`。`__tests__/` か `e2e/` の下でこれらに当たらないものは補助ファイル（実装にもテストにも数えず、head のまま）
- 差分は `git diff --name-status -z --no-renames <base>...HEAD`（名前の引用を避け、名前の変更は D＋A で受ける）
- 判定の理由の文は下の Task 1 の表のとおり（日本語、一字一句）
- Actions は他のワークフローと同じ commit SHA と版のコメントで固定する（`actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`、`actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0`）
- `pull_request_target` は使わない。新しいワークフローは `permissions: contents: read` だけ
- テストは `scripts/automation/__tests__/` に置く（`lib/` などには触らない）。Windows で1ファイル流すときは `npx vitest run C:/Users/fuuga/source/repos/fare-map-tdd/<path>`（大文字の `C:`）
- 文書・コメントは日本語。値やキーを書かない

## Review Focus

1. head で消したテスト（status D）は流せない。消したテストと実装の変更だけの PR は「テストが無い」で落ちる → Task 1 の `classify` のテスト
2. head で足した実装ファイル（status A）は、赤のときに消える。それを import するテストは読み込めずに落ちる＝赤 → Task 1 の `revertPlan` のテスト
3. 日本語や空白を含むパス → `parseNameStatus` が `-z` の出力を正しく割る → Task 1 のテスト
4. 補助ファイル（`e2e/helpers.ts`）と実装だけが変わった PR → 流すテストが無いので「テストが無い」で落ちる → Task 1 の `classify`/`judge` のテスト
5. `auto/` でないブランチの PR → job が skip され、人の PR を止めない → Task 2 のワークフローのテスト

---

### Task 1: 判定のスクリプト `tdd-evidence.ts`

**Files:**
- Create: `scripts/automation/tdd-evidence.ts`
- Test: `scripts/automation/__tests__/tdd-evidence.test.ts`

**Interfaces:**
- Produces（Task 2 が CLI を使う）:
  - `export type Change = { status: "A" | "M" | "D"; path: string }`
  - `export const IMPL_DIRS: readonly string[]`
  - `export function parseNameStatus(z: string): Change[]`（`--name-status -z` の出力。`A\0path\0M\0path\0…`）
  - `export type Classified = { unit: string[]; e2e: string[]; impl: Change[] }`（`unit`・`e2e` は流すテスト＝status A か M のものだけ。`impl` は実装の変更すべて）
  - `export function classify(changes: Change[]): Classified`
  - `export function revertPlan(impl: Change[]): { restore: string[]; remove: string[] }`（M と D は base から戻す、A は消す）
  - `export type Outcome = "pass" | "fail" | "timeout"`
  - `export function combine(outcomes: Outcome[]): Outcome`（timeout が1つでもあれば timeout、次に fail が1つでもあれば fail、それ以外 pass。空なら pass）
  - `export type RedOutcome = Outcome | "build-failed"`
  - `export type Verdict = { ok: boolean; reason: string }`
  - `export function judge(c: Classified, green: Outcome | null, red: RedOutcome | null): Verdict`
  - `export function renderSummary(c: Classified, green: Outcome | null, red: RedOutcome | null, v: Verdict): string`（Markdown。見出し `### 赤→緑の確認`、判定の行、表 `| テスト | 種類 |`、赤と緑の結果の行）
  - CLI: `node --no-warnings tdd-evidence.ts plan <base>` は `$GITHUB_OUTPUT` に `skip=true|false` と `e2e=true|false` を書く（`skip` は実装の変更が無いとき true）。
    `node --no-warnings tdd-evidence.ts run <base>` は緑→赤の順に流し、`renderSummary` を `$GITHUB_STEP_SUMMARY`（無ければ標準出力）に書き、`ok` でなければ終了コード 1

`judge` の判定（上から順に最初に当たるもの。理由の文は一字一句この表のとおり）:

| 条件 | ok | reason |
|---|---|---|
| `impl` が空 | true | `アプリの挙動を変えるファイルの変更が無いので、確かめることは無い` |
| `unit` と `e2e` が両方空 | false | `実装を変えているのに、テスト（__tests__/ の *.test.ts、e2e/ の *.spec.ts）が変わっていない` |
| green が `timeout` | false | `直した後のコードで、テストが時間内に終わらない` |
| green が `fail` | false | `直した後のコードで、変えたテストが通らない` |
| red が `build-failed` | false | `直す前のコードに戻すとビルドが壊れる（戻した範囲が足りない）` |
| red が `timeout` | false | `直す前のコードで、テストが時間内に終わらない` |
| red が `pass` | false | `変えたテストが、直す前のコードでも通る（変更を捕まえていない）` |
| red が `fail` | true | `変えたテストが、直す前のコードで落ち、直した後のコードで通る` |

`run` の手順（緑のあとに赤。作業ツリーは最後に `git checkout HEAD -- .` と足したファイルの復元で元に戻さなくてよい。CI の使い捨てのランナーで動く）:
1. 緑: `unit` があれば `npx vitest run <unit...>`（上限 10 分）、`e2e` があれば `npx playwright test <e2e...> --project chromium --project mobile-chrome`（上限 15 分）。結果を `combine`
2. 赤: `revertPlan` に従い `git checkout <base> -- <restore...>` と `remove` のファイルの削除。`e2e` があれば先に `npm run build`（上限 10 分。0 以外なら red = `build-failed` で終える）。同じテストを流して `combine`
3. 子プロセスは `spawnSync`。CI（Linux）では `shell: false`（パスは PR の中身なのでシェルに通さない）。Windows では `.cmd` を `shell: false` で起動できないので、
   `process.platform === "win32"` のときだけ `shell: true`（手元で試すためだけ）。上限を超えたら `timeout`
4. 緑が `pass` でなければ赤は流さない（red = null）

- [ ] **Step 1: 失敗するテストを書く**（`describe("parseNameStatus")`・`describe("classify")`・`describe("revertPlan")`・`describe("combine")`・`describe("judge")`・`describe("renderSummary")`）。少なくとも次を入れる:
  - `parseNameStatus("A\0lib/新しい 駅.ts\0M\0e2e/a.spec.ts\0D\0lib/old.ts\0")` が3件、パスが日本語と空白のまま
  - `classify` が `lib/x.ts`(M)・`data/fares.json`(M)・`public/a.svg`(A) を `impl` に、`lib/__tests__/x.test.ts`(M)・`lib/__tests__/g.slow.test.ts`(A) を `unit` に、`e2e/s.spec.ts`(A) を `e2e` に、`e2e/helpers.ts`(M)・`lib/__tests__/fixture.ts`(M)・`docs/a.md`(M)・`scripts/x.ts`(M) をどこにも入れない
  - `classify` が status D のテスト（`lib/__tests__/gone.test.ts`）を `unit` に入れない
  - `revertPlan([{A,"lib/new.ts"},{M,"lib/a.ts"},{D,"lib/b.ts"}])` が `{ restore: ["lib/a.ts","lib/b.ts"], remove: ["lib/new.ts"] }`
  - `combine([])==="pass"`、`combine(["pass","fail"])==="fail"`、`combine(["fail","timeout"])==="timeout"`
  - `judge` の表の8行それぞれ（ok と reason の完全一致）。加えて「補助ファイルと実装だけ」（`e2e/helpers.ts` と `lib/x.ts`）を `classify` してから `judge` すると「テストが無い」
  - `renderSummary` が `### 赤→緑の確認` と、流したテストのパスと、reason を含む
- [ ] **Step 2: 赤を見る** `npx vitest run C:/Users/fuuga/source/repos/fare-map-tdd/scripts/automation/__tests__/tdd-evidence.test.ts` → モジュールが無くて FAIL
- [ ] **Step 3: `tdd-evidence.ts` を書く**（上の Interfaces と手順。CLI は `import.meta.url === pathToFileURL(process.argv[1]).href` のときだけ動かす。既存の `pick-issue.ts` と同じ形）
- [ ] **Step 4: 緑を見る**（同じコマンド → PASS）。検出力: `judge` の red `pass` の行を ok にわざと変えて落ちるのを見て、バックアップから戻す
- [ ] **Step 5: 手元で CLI を通しで試す**（使い捨てのブランチ。終わったら消す。`lib/` は Edit で書き、テストを先に書く＝Probity と guard-shell-writes に従う）。worktree で `git switch -c scratch/tdd-ok`、`lib/__tests__/scratch.test.ts`（まだ無い関数 `scratchDouble` を `lib/scratch.ts` から import して `scratchDouble(2)===4`）を足し、次に `lib/scratch.ts` を足して commit →
  `node --no-warnings scripts/automation/tdd-evidence.ts run ci/tdd-evidence` が終了コード 0 と「直す前のコードで落ち」の理由。
  次に、テストを実装に依らない `expect(1).toBe(1)` にした commit で終了コード 1 と「変更を捕まえていない」。`git switch ci/tdd-evidence` で戻り、`git branch -D scratch/tdd-ok`
- [ ] **Step 6: 型・lint・整形** `npm run typecheck`・`npm run lint`・`npm run format:check` → 0
- [ ] **Step 7: コミット** `feat(automation): 自動修正の PR の赤→緑を確かめるスクリプトを足す`

### Task 2: ワークフロー `tdd-evidence.yml`

**Files:**
- Create: `.github/workflows/tdd-evidence.yml`
- Create: `scripts/automation/__tests__/workflows.test.ts`（テキストで読む。YAML のライブラリは使わない）

**Interfaces:**
- Consumes: Task 1 の CLI（`plan <base>`・`run <base>`）
- Produces: job 名 `tdd-evidence`（Task 3 の finalize が名前で待つ）

ワークフローの中身:
- `on: pull_request`（types は既定）。`permissions: contents: read`。`concurrency: tdd-evidence-${{ github.event.pull_request.number }}`、`cancel-in-progress: true`
- job `tdd-evidence`: `if: startsWith(github.head_ref, 'auto/')`、`runs-on: ubuntu-latest`、`timeout-minutes: 30`
- 手順: checkout（`ref: ${{ github.event.pull_request.head.sha }}`、`fetch-depth: 0`、`persist-credentials: false`）→
  base を求める（`git merge-base "$BASE_SHA" HEAD`、`BASE_SHA` は env で `github.event.pull_request.base.sha`）→
  base の版のスクリプトを写す（`git show "$BASE:scripts/automation/tdd-evidence.ts" > "$RUNNER_TEMP/tdd-evidence.ts"`）→
  `plan` → `skip` でなければ setup-node（`cache: npm`）と `npm ci` → `e2e` なら ci.yml と同じ3回試す Playwright の chromium のインストール → `run`
- `${{ }}` は `run:` に直接書かず env で渡す
- 冒頭のコメントに、なぜ PR の範囲で動かすか（シークレット無し・キャッシュは PR の範囲）と、なぜ ci.yml に入れないか（push 側の skip と同じ名前で並ぶ）を書く

- [ ] **Step 1: 失敗するテストを書く** `describe("tdd-evidence.yml")`:
  - `on:` の下が `pull_request` だけ（`push`・`schedule`・`workflow_dispatch`・`pull_request_target` が無い）
  - `permissions:` が `contents: read` だけ（`write` を含まない）
  - job `tdd-evidence` の `if:` が `startsWith(github.head_ref, 'auto/')`
  - スクリプトを `git show "$BASE:scripts/automation/tdd-evidence.ts"` で写し、`$RUNNER_TEMP/tdd-evidence.ts` を動かしている（作業ツリーの `scripts/automation/tdd-evidence.ts` を直接 `node` で動かしていない）
  - `run:` の行に `${{` が無い
  - `.github/workflows/` のどのファイルにも、コメントを除いて `pull_request_target` が無い
- [ ] **Step 2: 赤を見る**（ファイルが無くて FAIL）
- [ ] **Step 3: ワークフローを書く**
- [ ] **Step 4: 緑を見る**。検出力: `if:` の行を消して落ちるのを見て、バックアップから戻す
- [ ] **Step 5: コミット** `ci: 自動修正の PR で赤→緑を確かめるワークフローを足す`

### Task 3: 自動修正の流れにつなぐ

**Files:**
- Modify: `.github/workflows/auto-fix-round.yml`（fix ジョブ: 設定の JSON に `"disableAllHooks":true`、`npx --no-install probity --version` の手順を消す、`PROBITY_LOG` の env を消す、Result の要約から `probity-summary.ts` の行を消す。publish ジョブ: `TDD_GUARD` の env と `$TDD_GUARD` を消し、コメントを直す）
- Modify: `scripts/automation/check-diff.ts`（`tddGuard` の引数・`--tdd-guard`・`touchesTddDirs`・その理由の文を消す）、`scripts/automation/__tests__/check-diff.test.ts`（対応するテストを消す）
- Delete: `scripts/automation/probity-summary.ts`、`scripts/automation/__tests__/probity-summary.test.ts`
- Modify: `.github/workflows/auto-fix.yml`（finalize の `ready)` の分岐: 必須チェックが通ったあと、`tdd-evidence` を名前で待つ）
- Modify: `.claude/automation/fix.md`（手順 3 に1文足す）
- Modify: `scripts/automation/__tests__/workflows.test.ts`

finalize の待ち方: `gh pr checks "$pr" --json name,bucket` から `name == "tdd-evidence"` を探し、60 秒おきに最大 40 回。`bucket` が `pass` か `skipping` なら ready へ進む。`fail`・`cancel` か、40 回で出てこない・終わらないなら
`to_human "赤→緑の確認（tdd-evidence）が通りませんでした（または40分で終わりませんでした）。PR の Checks の要約欄に理由があります。"`

fix.md の手順 3 の後ろに足す文: `PR の CI（tdd-evidence）が、変えたテストを直す前のコードで流して落ちること、直した後で通ることを確かめる。テストを足さない実装の変更や、直す前でも通るテストは人に回る。画面の変更は e2e/ の *.spec.ts で示す。`

- [ ] **Step 1: 失敗するテストを足す**（`workflows.test.ts` に `describe("自動修正の流れ")`）:
  - auto-fix-round.yml の fix ジョブが Claude に渡す設定の JSON に `"disableAllHooks":true` がある
  - auto-fix-round.yml に `probity`・`PROBITY`・`--tdd-guard`・`TDD_GUARD` が無い
  - auto-fix.yml に `tdd-evidence` の名前で待つ行（`"tdd-evidence"` を含む行）がある
  - `.claude/automation/fix.md` に `tdd-evidence` がある
- [ ] **Step 2: 赤を見る**
- [ ] **Step 3: 上の Files のとおり変える**。`check-diff.test.ts` から消すのは `tddGuard`・`touchesTddDirs` の検査だけ（`touchesUi` は残す）
- [ ] **Step 4: 緑を見る**。`npx vitest run C:/Users/fuuga/source/repos/fare-map-tdd/scripts/` → PASS。`grep -rn "probity-summary\|tdd-guard\|tddGuard" scripts .github` が何も出ない
- [ ] **Step 5: コミット**（2つに分ける）`ci(automation): CI の修正役では Probity を止め、--tdd-guard を外す`、`ci(automation): 自動修正の finalize が赤→緑の確認を待つ`

### Task 4: 記録と手順書

**Files:**
- Create: `docs/decisions/0015-tdd-evidence-instead-of-probity-in-ci.md`（`docs/decisions/README.md` の書式。決めた人: 方式はユーザー（4案から推奨案を選んだ）、細部は AI。選択肢は spec の4案: 後から赤→緑・上限付きの別キー・案A の作り直し・今のまま。結果に spec の「残るリスク」を要約）
- Modify: `docs/decisions/0012-no-token-for-probity-in-ci.md`（状態を `0015 で置き換えた（2026-12-14）` に）、`docs/decisions/README.md`（一覧に 0015 の行）
- Modify: `docs/automation.md`（Probity の節（108 行目付近）を赤→緑の説明に置き換え、`AUTOMATION_PROBITY_VERIFIED` を消す。準備の手順の ruleset の必須チェックに `tdd-evidence` を足す）
- Modify: `docs/DEVELOPMENT.md`（75 行目付近の変数の一覧から `AUTOMATION_PROBITY_VERIFIED` を消す）
- Modify: `C:\Users\fuuga\.claude\projects\c--Users-fuuga-source-repos-fare-map\memory\probity-ci-not-logged-in.md`（0015 で赤→緑に置き換えたこと、`AUTOMATION_PROBITY_VERIFIED` は使わなくなったこと）

- [ ] **Step 1: 書く**
- [ ] **Step 2: 確かめる** `grep -rn "AUTOMATION_PROBITY_VERIFIED" --exclude-dir=node_modules .` が、0012・0015・spec・この計画だけ。`npm run format:check` → 0
- [ ] **Step 3: 全体** `npm test`・`npm run typecheck`・`npm run lint` → 0
- [ ] **Step 4: コミット** `docs(automation): 赤→緑の確認に置き換えた決定 0015 と手順書`
