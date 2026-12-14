# 自動修正の TDD を赤→緑で確かめる Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 自動修正の PR がアプリの挙動を変えるとき、「変えたテストが直す前のコードで落ち、直した後で通る」ことを PR の CI が機械的に確かめ、CI の修正役からは Probity を外す。

**Architecture:** 判定は Node の組み込みだけを使う1ファイルのスクリプト `scripts/automation/tdd-evidence.ts`（純粋な関数＋CLI）に置く。新しいワークフロー `tdd-evidence.yml`（`pull_request` だけ、同じリポジトリの `auto/` のブランチだけ）が base の版のスクリプトを写して動かす。自動修正（`auto-fix-round.yml`・`auto-fix.yml`）は Probity と `--tdd-guard` を外し、finalize が `tdd-evidence` を名前で待つ。

**Tech Stack:** Node 24（`node --no-warnings x.ts` で直接実行。型は消せる構文だけ）、Vitest、Playwright、Next.js 16、GitHub Actions。

**Spec:** `docs/superpowers/specs/2026-12-14-tdd-evidence-design.md`

## Global Constraints

- 作業場所は worktree `C:\Users\fuuga\source\repos\fare-map-tdd`（ブランチ `ci/tdd-evidence`、`npm ci` 済み）
- `tdd-evidence.ts` は Node の組み込みだけを import する（ワークフローが base の版を1ファイルだけ `$RUNNER_TEMP` に写して動かすため）
- 実装に数えるもの（`isImpl`）: `lib/` `app/` `components/` `hooks/` `data/` `public/` の下（定数 `IMPL_DIRS`、この順）と、ルート直下（`/` を含まない）の `.ts` `.tsx` `.js` `.mjs` のファイル。ただしテストと補助ファイルは除く
- 単体テスト: `/(^|\/)__tests__\/.*\.test\.ts$/`。画面のテスト: `/^e2e\/.*\.spec\.ts$/`。`__tests__/` か `e2e/` の下でこれらに当たらないものは補助ファイル
- 差分は `git diff --name-status -z --no-renames <base>...HEAD`。status は A・M・D だけを受け、それ以外（T など）は throw して検査を落とす
- git は必ず `-c core.hooksPath=/dev/null -c core.fsmonitor=false --literal-pathspecs` を付けて呼ぶ
- 子プロセスは `process.execPath`（node）で CLI の JS を直接起動し、どの OS でも `shell: false`、`stdio: "inherit"`。使うのは
  `node_modules/vitest/vitest.mjs`、`node_modules/@playwright/test/cli.js`、`node_modules/next/dist/bin/next`、`scripts/copy-maplibre-worker.mjs`
- 判定の理由の文は Task 1 の表のとおり（一字一句）
- Actions は他のワークフローと同じ SHA と版のコメントで固定する（`actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`、`actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0`）
- `pull_request_target` は使わない。新しいワークフローは `permissions: contents: read` だけで、`secrets.` を参照しない
- 各 commit の前に `npm run format:check`（YAML も整形の対象）。テストは `scripts/automation/__tests__/` に置く。Windows で1ファイル流すときは `npx vitest run C:/Users/fuuga/source/repos/fare-map-tdd/<path>`（大文字の `C:`）
- 文書・コメントは日本語。値やキーを書かない

## Review Focus

1. head で消したテスト（D）は流さない。消したテストと実装の変更だけなら「テストが無い」で落ちる → Task 1 `classify`
2. head で足した実装（A）は赤で消える。それを import する単体テストは読み込めずに落ちる＝赤。画面のテストがあっても、赤のビルドは base の木で行うので型エラーで壊れない → Task 1 `toBase` と Step 5 の3つめの試し
3. 日本語・空白を含むパス → `-z` で正しく割る。T など未知の status → throw → Task 1 `parseNameStatus`
4. 補助ファイル（`e2e/helpers.ts`）と実装だけの PR → 流すテストが無いので「テストが無い」 → Task 1 `classify`/`judge`
5. `auto/` でない PR と fork からの PR → job が skip され、人の PR を止めない → Task 2 のワークフローのテスト

---

### Task 1: 判定のスクリプト `tdd-evidence.ts`

**Files:**
- Create: `scripts/automation/tdd-evidence.ts`
- Test: `scripts/automation/__tests__/tdd-evidence.test.ts`

**Interfaces（Task 2 が CLI を使う）:**
- `export type Change = { status: "A" | "M" | "D"; path: string }`
- `export const IMPL_DIRS: readonly string[]`
- `export function parseNameStatus(z: string): Change[]`（`A\0path\0M\0path\0…`。A・M・D 以外は `throw new Error(\`扱えない変更の種類: ${status} ${path}\`)`）
- `export function isImpl(path: string): boolean`
- `export type Classified = { unit: string[]; e2e: string[]; impl: Change[] }`（`unit`・`e2e` は流すテスト＝A か M のものだけ）
- `export function classify(changes: Change[]): Classified`
- `export function toBase(changes: Change[]): { restore: string[]; remove: string[] }`（M・D は base から戻す、A は消す）
- `export function toHead(changes: Change[]): { restore: string[]; remove: string[] }`（A・M は HEAD から戻す、D は消す）
- `export type Outcome = "pass" | "fail" | "timeout" | "error"`
- `export function combine(outcomes: Outcome[]): Outcome`（強い順に error > timeout > fail > pass。空なら pass）
- `export function outcomeOf(r: { status: number | null; error?: { code?: string } }): Outcome`（`error.code === "ETIMEDOUT"` → timeout、それ以外で `status === null` か `error` あり → error、0 → pass、それ以外 → fail）
- `export type RedOutcome = Outcome | "build-failed"`
- `export type Verdict = { ok: boolean; reason: string }`
- `export function judge(c: Classified, green: Outcome | null, red: RedOutcome | null): Verdict`
- `export function renderSummary(c: Classified, green: Outcome | null, red: RedOutcome | null, v: Verdict): string`
  （Markdown。見出し `### 赤→緑の確認`、判定と reason の行、流したテストの表 `| テスト | 種類 |`（種類は `単体` か `画面`）、`赤（直す前）: …`・`緑（直した後）: …` の行。パスの `|` `` ` `` `<` は `\|` `` \` `` `&lt;` にする）
- CLI: `node --no-warnings tdd-evidence.ts plan <base>` は `$GITHUB_OUTPUT` に `skip=true|false`（`impl` が空なら true）と `e2e=true|false` を書く。
  `node --no-warnings tdd-evidence.ts run <base>` は緑→赤の順に流し、`renderSummary` を `$GITHUB_STEP_SUMMARY`（無ければ標準出力）に書き、`ok` でなければ終了コード 1

`judge`（上から最初に当たるもの。reason は一字一句この表）:

| 条件 | ok | reason |
|---|---|---|
| `impl` が空 | true | `アプリの挙動を変えるファイルの変更が無いので、確かめることは無い` |
| `unit` と `e2e` が両方空 | false | `実装を変えているのに、テスト（__tests__/ の *.test.ts、e2e/ の *.spec.ts）が変わっていない` |
| green が `error` | false | `直した後のコードで、テストを起動できない` |
| green が `timeout` | false | `直した後のコードで、テストが時間内に終わらない` |
| green が `fail` | false | `直した後のコードで、変えたテストが通らない` |
| red が `build-failed` | false | `直す前のコードがビルドできない` |
| red が `error` | false | `直す前のコードで、テストを起動できない` |
| red が `timeout` | false | `直す前のコードで、テストが時間内に終わらない` |
| red が `pass` | false | `変えたテストが、直す前のコードでも通る（変更を捕まえていない）` |
| red が `fail` | true | `変えたテストが、直す前のコードで落ち、直した後のコードで通る` |

`run` の手順（CI の使い捨てのランナーで動くので、最後に作業ツリーを元に戻さない。上限は分）:
1. 緑: `unit` があれば vitest `run <unit...>`（4）。`e2e` があれば「画面のテストの流し方」（ビルド 6、テスト 8）。`combine`。`pass` でなければ赤は流さない（red = null）
2. 赤: `e2e` があれば、まず**全部の変更**を `toBase` して base の木にし、ビルド（6。0 以外なら red = `build-failed` で終える）。
   次に、実装でない変更を `toHead` で head に戻す（ビルドの結果 `.next` はそのまま）。`e2e` が無ければ、実装だけを `toBase`。
   どちらも、そのうえで緑と同じテストを流し（単体 4、画面 8）、`combine`
3. 画面のテストの流し方: ビルド＝`node scripts/copy-maplibre-worker.mjs` のあと `node node_modules/next/dist/bin/next build`。
   テスト＝`next start -p 3100`（env `RATE_LIMIT_CAPACITY=1000`）を `spawn` で起こし、`http://127.0.0.1:3100` が応答するまで最大 60 秒待ち、
   `E2E_BASE_URL=http://127.0.0.1:3100` を付けて Playwright `test <e2e...> --project chromium --project mobile-chrome`、終わったらサーバーを止める。
   Playwright の位置引数は正規表現なので、各パスを正規表現のエスケープにかけ `^…$` で包む。
   （`playwright.config.ts` の webServer は使わない。使うと毎回ビルドし直し、赤で head のテストまで型検査されるため）

- [ ] **Step 1: 失敗するテストを書く**（`describe` は関数ごと）。少なくとも次を入れる:
  - `parseNameStatus("A\0lib/新しい 駅.ts\0M\0e2e/a.spec.ts\0D\0lib/old.ts\0")` が3件でパスがそのまま。`parseNameStatus("T\0lib/x.ts\0")` が throw
  - `classify`: `lib/x.ts`・`data/fares.json`・`public/a.svg`・`proxy.ts` は `impl`。`lib/__tests__/x.test.ts`(M)・`lib/__tests__/g.slow.test.ts`(A) は `unit`。`e2e/s.spec.ts`(A) は `e2e`。`e2e/helpers.ts`・`lib/__tests__/fixture.ts`・`docs/a.md`・`scripts/x.ts` はどこにも入らない。`lib/__tests__/gone.test.ts`(D) は `unit` に入らない
  - `toBase([{A,"lib/new.ts"},{M,"lib/a.ts"},{D,"lib/b.ts"}])` が `{ restore: ["lib/a.ts","lib/b.ts"], remove: ["lib/new.ts"] }`、`toHead` の同じ入力が `{ restore: ["lib/new.ts","lib/a.ts"], remove: ["lib/b.ts"] }`
  - `combine([])==="pass"`、`combine(["pass","fail"])==="fail"`、`combine(["fail","timeout"])==="timeout"`、`combine(["timeout","error"])==="error"`
  - `outcomeOf`: `{status:0}`→pass、`{status:1}`→fail、`{status:null,error:{code:"ETIMEDOUT"}}`→timeout、`{status:null,error:{code:"ENOENT"}}`→error、`{status:null}`→error
  - `judge` の表の10行それぞれ（ok と reason の完全一致）。加えて `e2e/helpers.ts` と `lib/x.ts` だけを `classify` して `judge(…, null, null)` すると「テストが変わっていない」
  - `renderSummary` が `### 赤→緑の確認`、流したテストのパス、reason を含み、パス `e2e/a|b.spec.ts` を `e2e/a\|b.spec.ts` にする
- [ ] **Step 2: 赤を見る** `npx vitest run C:/Users/fuuga/source/repos/fare-map-tdd/scripts/automation/__tests__/tdd-evidence.test.ts` → モジュールが無くて FAIL
- [ ] **Step 3: `tdd-evidence.ts` を書く**（Interfaces と手順のとおり。CLI は `import.meta.url === pathToFileURL(process.argv[1]).href` のときだけ動く。`pick-issue.ts` と同じ形）
- [ ] **Step 4: 緑を見る**（同じコマンド → PASS）。検出力: `judge` の red `pass` の行をわざと ok にして落ちるのを見て、バックアップから戻す
- [ ] **Step 5: 型・lint・整形** `npm run typecheck`・`npm run lint`・`npm run format:check` → 0。**コミット** `feat(automation): 自動修正の PR の赤→緑を確かめるスクリプトを足す`
- [ ] **Step 6: 手元で CLI を通しで試す**（コミットのあと。`git status --porcelain` が空なのを確かめてから使い捨てのブランチ `scratch/tdd` を作る。`lib/` は Edit で、テストを先に書く＝Probity と guard-shell-writes に従う。add はファイル名を指定する。各回の `run` のあとは `git reset --hard HEAD`（scratch の上だけ）。最後に `git switch ci/tdd-evidence` と `git branch -D scratch/tdd`）
  1. 通る例: `lib/__tests__/scratch.test.ts`（`lib/scratch.ts` の `scratchDouble` を import し `scratchDouble(2)===4`）→ `lib/scratch.ts` を足して commit → `node --no-warnings scripts/automation/tdd-evidence.ts run ci/tdd-evidence` が終了コード 0
  2. 捕まえていない例: 1 に続けて、テストを import ごと消して `expect(1).toBe(1)` だけにした commit → 終了コード 1、reason が「直す前のコードでも通る」
  3. 画面のテストと型の例: 1 に続けて、`public/scratch.txt`（中身 `ok`）と、`/scratch.txt` が 200 で `ok` を返すことを見る `e2e/scratch.spec.ts` を足して commit（単体テストは `scratchDouble` を import したまま）→ 終了コード 0（赤のビルドが型エラーで壊れないこと）

### Task 2: ワークフロー `tdd-evidence.yml`

**Files:**
- Create: `.github/workflows/tdd-evidence.yml`
- Create: `scripts/automation/__tests__/workflows.test.ts`（テキストで読む。YAML のライブラリは使わない）

**Interfaces:**
- Consumes: Task 1 の CLI（`plan <base>`・`run <base>`）
- Produces: job 名 `tdd-evidence`（Task 3 の finalize が名前で待つ）

中身:
- `on: pull_request`（types は既定。`paths:`・`branches:` の絞り込みは付けない）。`permissions: contents: read`。`concurrency` は `tdd-evidence-${{ github.event.pull_request.number }}`、`cancel-in-progress: true`
- job `tdd-evidence`（別の `name:` を付けない）: `if: startsWith(github.head_ref, 'auto/') && github.event.pull_request.head.repo.full_name == github.repository`、`runs-on: ubuntu-latest`、`timeout-minutes: 45`
- 手順: checkout（`ref: ${{ github.event.pull_request.head.sha }}`、`fetch-depth: 0`、`persist-credentials: false`）→ setup-node（24、`cache: npm`）→
  base を求める（env `BASE_SHA: ${{ github.event.pull_request.base.sha }}`、`git merge-base "$BASE_SHA" HEAD` を `$GITHUB_ENV` の `BASE` に）→
  base の版を写す（`git show "$BASE:scripts/automation/tdd-evidence.ts" > "$RUNNER_TEMP/tdd-evidence.ts"`）→
  `node --no-warnings "$RUNNER_TEMP/tdd-evidence.ts" plan "$BASE"`（id `plan`）→ `steps.plan.outputs.skip != 'true'` なら `npm ci` →
  `steps.plan.outputs.e2e == 'true'` なら ci.yml と同じ3回試す chromium のインストール → `skip != 'true'` なら `run "$BASE"`
- `${{ }}` は `run:` に直接書かず env で渡す
- 冒頭のコメント: PR の範囲で動く（キャッシュは PR の範囲）。同じリポジトリのブランチの `pull_request` は YAML が参照すればシークレットを受け取れるので、
  ここでは `secrets.` を参照しない。AI はこの YAML を変えられない（check-diff が `.github/` を止め、App に Workflows の権限が無い）。
  base の版のスクリプトを写すのは、PR のコードが1つも動く前。ci.yml に入れないのは、push 側で skip された同じ名前のチェックと並ぶため

- [ ] **Step 1: 失敗するテストを書く** `describe("tdd-evidence.yml")`:
  - `on:` の下が `pull_request` だけ（`push`・`schedule`・`workflow_dispatch`・`pull_request_target` が無い）。`paths:`・`branches:` が無い
  - `permissions:` が `contents: read` だけ（`write` を含まない）。`secrets.` が無い
  - job `tdd-evidence` の `if:` が `startsWith(github.head_ref, 'auto/')` と `head.repo.full_name == github.repository` を含む。job に `name:` が無い
  - `git show "$BASE:scripts/automation/tdd-evidence.ts"` で写し、`$RUNNER_TEMP/tdd-evidence.ts` を動かす（`node --no-warnings scripts/automation/tdd-evidence.ts` を含まない）
  - setup-node の手順が `plan` の手順より前
  - `run:` のブロックに `${{` が無い
  - `.github/workflows/` のどのファイルにも、コメントの行を除いて `pull_request_target` が無い
- [ ] **Step 2: 赤を見る**（ファイルが無くて FAIL）
- [ ] **Step 3: ワークフローを書く**
- [ ] **Step 4: 緑を見る**。検出力: `if:` の行を消して落ちるのを見て、バックアップから戻す。`npm run format:check` → 0
- [ ] **Step 5: コミット** `ci: 自動修正の PR で赤→緑を確かめるワークフローを足す`

### Task 3: 自動修正の流れにつなぐ

**Files:**
- Modify: `.github/workflows/auto-fix-round.yml`
  - fix ジョブ: 設定の JSON に `"disableAllHooks":true` を足し、コメントに理由（`--settings` の `disableAllHooks` はプロジェクトのフックより優先。赤→緑は PR の CI の `tdd-evidence` が見る）。`npx --no-install probity --version` の手順、`PROBITY_LOG` の env とそのコメント、Result の要約の `probity-summary.ts` の行を消す
  - `--disallowedTools` の `Edit(probity.config.ts),Write(probity.config.ts)` と 173 行目のコメントは残す（手元の Probity の設定を AI に変えさせない。publish の check-diff も止める）
  - publish ジョブ: `TDD_GUARD` の env とコメント、`$TDD_GUARD` を消す
- Modify: `scripts/automation/check-diff.ts`（`opts` の引数、`--tdd-guard`、`touchesTddDirs`、その理由の文を消す）、`scripts/automation/__tests__/check-diff.test.ts`（`touchesTddDirs` と `tddGuard` の検査を消し、残すテストの `checkDiff(…, { tddGuard: false })` の第2引数も消す。`touchesUi` は残す）
- Delete: `scripts/automation/probity-summary.ts`、`scripts/automation/__tests__/probity-summary.test.ts`
- Modify: `.github/workflows/auto-fix.yml`（finalize の `timeout-minutes` を 50 → 100。`ready)` の分岐で、必須チェックが通ったあと `tdd-evidence` を名前で待つ）
- Modify: `.claude/automation/fix.md`（手順 3 の対象に `data/`・`public/` を足し、手順 3 の後ろに1文足す）
- Modify: `scripts/automation/__tests__/workflows.test.ts`

finalize の待ち方（`ready)` の中、必須チェックの `if` が真のとき、ラベルを付ける前）:
`b=$(gh pr checks "$pr" --json name,bucket --jq '[.[] | select(.name=="tdd-evidence") | .bucket] | last // ""' 2>/dev/null) || b=""` を 60 秒おきに最大 45 回。
`pass` か `skipping` で先へ進む。`fail`・`cancel` か、45 回で `pending`/空のままなら
`to_human "赤→緑の確認（tdd-evidence）が通りませんでした（または45分で終わりませんでした）。PR の Checks の要約欄に理由があります。"` して ready にしない。

fix.md に足す文: `PR の CI（tdd-evidence）が、変えたテストを直す前のコードで流して落ちること、直した後で通ることを確かめる。テストを足さない実装の変更や、直す前でも通るテストは人に回る。画面の変更は e2e/ の *.spec.ts で示す。`

- [ ] **Step 1: 失敗するテストを足す**（`workflows.test.ts` に `describe("自動修正の流れ")`）:
  - auto-fix-round.yml の設定の JSON に `"disableAllHooks":true`
  - auto-fix-round.yml に `probity-summary`・`PROBITY_LOG`・`probity --version`・`--tdd-guard`・`TDD_GUARD`・`AUTOMATION_PROBITY_VERIFIED` が無い
  - auto-fix.yml に `select(.name=="tdd-evidence")` があり、finalize の `timeout-minutes` が 100
  - `.claude/automation/fix.md` に `tdd-evidence` がある
- [ ] **Step 2: 赤を見る**
- [ ] **Step 3: 上の Files のとおり変える**
- [ ] **Step 4: 緑を見る** `npx vitest run C:/Users/fuuga/source/repos/fare-map-tdd/scripts/` → PASS。`npm run typecheck`・`format:check` → 0。`grep -rn "probity-summary\|tdd-guard\|tddGuard\|TDD_GUARD" scripts .github` が何も出ない
- [ ] **Step 5: コミット**（2つに分ける）`ci(automation): CI の修正役では Probity を止め、--tdd-guard を外す`、`ci(automation): 自動修正の finalize が赤→緑の確認を待つ`

### Task 4: 記録と手順書

**Files:**
- Create: `docs/decisions/0015-tdd-evidence-instead-of-probity-in-ci.md`（`docs/decisions/README.md` の書式。決めた人: 方式はユーザー（4案から推奨案を選んだ）、細部は AI。選択肢:
  ①後から赤→緑を確かめる（Probity を CI で止め、PR の CI が「変えたテストが直す前で落ち、後で通る」を確かめる。トークンは AI の近くに置かない）
  ②上限付きの別の API キーを Probity に渡す（漏れても損は上限まで。キーの作成と料金が要る）
  ③0012 の案A を作り直す（トークンをファイルで Probity だけに渡し、差し替え攻撃まで塞ぐ。守りが Claude Code の内部の動きに頼る点は残る）
  ④今のまま（アプリ本体の修正は人に回し続ける）。結果に spec の「残るリスク」の要約と、spec の「AI の判断」の一覧）
- Modify: `docs/decisions/0012-no-token-for-probity-in-ci.md`（状態を `0015 で置き換えた（2026-12-14）` にする。本文は変えない）、`docs/decisions/README.md`（一覧に 0015 の行）
- Modify: `docs/automation.md`
  - 44 行目付近の表に `tdd-evidence.yml` の行（動かすもの: 変えたテストを直す前と後で流す。権限: `contents: read`、シークレット無し）
  - 51〜53 行目・62 行目付近のフックの説明と、108 行目付近の Probity の節を、赤→緑の説明に直す（CI の修正役ではフックを全部止める）。`AUTOMATION_PROBITY_VERIFIED` を消す
  - 準備の手順に新しい項目: ruleset「main を守る」（ID は 0010 にある）の必須チェックに `tdd-evidence` を足す（`gh` のコマンドか画面の手順。ユーザーが行う）
  - 「merge のあとの試し」の節: `auto/trial-<日付>` のブランチで draft の PR を2つ（通る例＝実装と単体テストと画面のテスト、落ちる例＝実装だけ）出し、`tdd-evidence` が通る・落ちることを見て閉じる
- Modify: `docs/DEVELOPMENT.md`（75 行目付近の変数の一覧から `AUTOMATION_PROBITY_VERIFIED` を消す）
- Modify: `C:\Users\fuuga\.claude\projects\c--Users-fuuga-source-repos-fare-map\memory\probity-ci-not-logged-in.md` と同じ場所の `MEMORY.md` のその行（0015 で赤→緑に置き換え、`AUTOMATION_PROBITY_VERIFIED` は使わなくなった）

- [ ] **Step 1: 書く**
- [ ] **Step 2: 確かめる** `grep -rn "AUTOMATION_PROBITY_VERIFIED" --exclude-dir=node_modules --exclude-dir=.git .` が、0009・0012・0015・spec・この計画だけ。`npm run format:check` → 0
- [ ] **Step 3: 全体** `npm test`・`npm run typecheck`・`npm run lint` → 0
- [ ] **Step 4: コミット** `docs(automation): 赤→緑の確認に置き換えた決定 0015 と手順書`

## merge のあとにやること（ユーザーの OK が要る。この計画の実装役はやらない）

- ruleset の必須チェックに `tdd-evidence` を足す（手順書のとおり）
- 手順書の「merge のあとの試し」で、CI の上で通る例と落ちる例を1回ずつ確かめる
- meeting-station に同じ変更を写す
