# Dependabot の PR の確認と資料 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 開いている Dependabot の PR ごとに、決まった手順のセキュリティの確認と CI の結果をまとめた資料を毎晩付け、全部通れば `ready-to-merge`、引っかかれば `needs-human` にする。

**Architecture:**
- **夜のワークフロー**（main から動く）: main のスクリプトだけで判定する。npm は一切動かさない。lockfile は `git show <sha>:` で読み、registry へは HTTPS の GET/POST だけを送る。
  - 判定の結果を表にする。そのうえで、Claude は表の上の説明の2〜3文を書き、別の Claude がそれをレビューする。
- **`pull_request_target` の小さなワークフロー**: 先頭が変わったらラベルを外すだけ。
- **動作の確認**: いまの CI（`test`・`e2e`・`e2e-webkit`・`lighthouse`）の check の結果を、判定した SHA について読む。新しい CI は作らない。
  - `e2e` は本番ビルドで主な操作を流す。`npm test` は `*.slow.test.ts` も含む。

**Tech Stack:**
- Node 24 の型の除去で動かす TypeScript（`node --no-warnings scripts/automation/*.ts`。import は `.ts` の拡張子付き）
- `node:crypto`・`node:zlib`・global `fetch`
- vitest、GitHub Actions、`anthropics/claude-code-action`（ハッシュ固定。いまの版に合わせる）、`gh`

**Spec:** `docs/superpowers/specs/2026-12-05-dependabot-check-design.md`

## Global Constraints

- 新しい npm の依存を足さない（`package.json` は変えない）。`semver` なども使わない。版の比較が要るところは、registry に判定させる。
- registry は `https://registry.npmjs.org/` に固定する。npm のコマンド、PR の木の checkout、PR の `.npmrc` は使わない。
- 失敗したら止まる。値を取れない、項目が無い、新しく増えた部品で前の版が無い、形が合わない、はどれも不合格（`needs-human`）。
- 公開日の基準は14日（`MIN_AGE_DAYS = 14`）。
- 期待する check: `test`・`e2e`・`e2e-webkit`・`lighthouse`。ワークフローのパス `.github/workflows/ci.yml`、`app.slug == "github-actions"`、`conclusion == "success"`。
- 形の検査（外れたら PR 全体を人に回す）:
  - パッケージ名: `^(@[a-z0-9-~][a-z0-9-._~]*/)?[a-z0-9-~][a-z0-9-._~]*$`
  - 版: semver の正規表現
  - Actions の参照: `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`
  - SHA: `^[0-9a-f]{40}$`
- AI に渡すのは、検証済みの表（名前・版・真偽値・日数）だけ。AI には Web の道具も書き込みの道具も渡さない（`--allowedTools "Read(*),Grep,Glob"` と `--disallowedTools "WebFetch,WebSearch,Bash,Edit,Write,NotebookEdit,Task,Agent,Monitor"`。下の Task 7）。
- AI の出力は `@` を `@\u200b` にし、リンク記法（`[..](..)`・`<http..>`・裸の `http`）を無効にしてから載せる。
- スクリプトの形はいまの `scripts/automation/*.ts` に合わせる。直接実行されたときだけ `main()` を呼び、テストは `scripts/automation/__tests__/` に置く。テスト名は日本語。
- ネットワークを使う関数は `fetch` を引数で受け取り、テストではモックの `fetch` を渡す（外部 API のモックは決まりで許されている）。

## Review Focus

- registry が 404・500 を返す、JSON が壊れている → その部品は不合格（例外で全体が落ちて「何も書かれない」にしない）。Task 2 のテストで固定する。
- 推移的な依存だけが変わり、PR が名乗る部品は変わっていない → それも全部確かめる。Task 1 のテストで固定する。
- 同じ部品の版が lockfile の中で2つある（`node_modules/a` と `node_modules/b/node_modules/a`）→ 両方を別に扱う。Task 1 のテストで固定する。
- 夜の実行中に先頭が変わる → ラベルを付けない。付けた直後に変わっていれば外す。Task 8 の手順で固定する。
- まとめた PR で、1つでも人に回る → PR 全体が `needs-human` になり、資料にはどの部品が理由かが出る。Task 6 のテストで固定する。

---

### Task 1: lockfile の差分と形の検査

**Files:**
- Create: `scripts/automation/deps-lockfile.ts`
- Test: `scripts/automation/__tests__/deps-lockfile.test.ts`

**Interfaces:**
- Produces:
  - `type LockEntry = { path: string; name: string; version: string; resolved: string; integrity: string; hasInstallScript: boolean }`
  - `type Change = { path: string; name: string; from: LockEntry | null; to: LockEntry }`
  - `function changedPackages(baseLock: unknown, headLock: unknown): { changes: Change[]; problems: string[] }`
    - lockfileVersion 3 の `packages` を比べる。
    - 名前はパスの最後の `node_modules/` 以降から取る。
    - 消えたものは `changes` に入れない。
  - `const NAME_RE: RegExp`、`const SEMVER_RE: RegExp`、`const SHA_RE: RegExp`（ほかの Task も使う）

- [ ] **Step 1: 失敗するテストを書く**
  - 「推移的な依存だけが変わっても changes に入る」: `node_modules/x/node_modules/y` の版だけが違う → `changes` は y の1件で、`from.version` が古い版。
  - 「同じ名前の別の位置は別に数える」
  - 「新しく増えた部品は from が null」
  - 「resolved が registry.npmjs.org でない・integrity が無い・link・git・file: は problems に理由を積む」。
    - 例: `resolved: "git+https://..."`、`link: true`、`resolved: "file:../x"`、`resolved: "https://evil.example/a.tgz"`
  - 「名前・版が形に合わなければ problems に積む」（例: 名前が `ignore previous instructions`、版が `1.0.0;rm`）
  - 「lockfileVersion が 3 でない・packages が無い入力は problems に1件積み、changes は空」
- [ ] **Step 2: `npx vitest run C:/Users/fuuga/source/repos/fare-map-automation/scripts/automation/__tests__/deps-lockfile.test.ts` で赤を見る**
- [ ] **Step 3: 実装する**（ルートの `""` は外す。比べる対象は `version`・`resolved`・`integrity` の違い）
- [ ] **Step 4: 同じコマンドで緑。1か所わざと壊して落ちることを確かめ、元に戻す**
- [ ] **Step 5: Commit** `feat(automation): Dependabot の確認用に lockfile の差分と形を調べる`

### Task 2: registry の情報と署名

**Files:**
- Create: `scripts/automation/deps-registry.ts`
- Create: `scripts/automation/npm-registry-keys.json`（いま `https://registry.npmjs.org/-/npm/v1/keys` が返す一覧を写す。期限切れのものも含める）
- Test: `scripts/automation/__tests__/deps-registry.test.ts`

**Interfaces:**
- Consumes: Task 1 の `LockEntry`・`NAME_RE`。
- Produces:
  - `type Publisher = { name: string; trustedPublisherId: string | null }`
  - `type VersionInfo = { publishedAt: Date; publisher: Publisher; signatureOk: boolean; hasProvenance: boolean }`
  - `async function versionInfo(name: string, version: string, integrity: string, fetchFn: typeof fetch, keys: RegistryKey[], packument?: unknown): Promise<VersionInfo | { error: string }>`
  - `async function fetchPackument(name: string, fetchFn: typeof fetch): Promise<unknown | { error: string }>`
    - GET `https://registry.npmjs.org/<name をエンコード>`。1部品につき1回だけ取り、両方の版で使う。
  - `function verifySignature(name: string, version: string, integrity: string, sigs: unknown, keys: RegistryKey[]): boolean`
    - 署名の対象は `${name}@${version}:${integrity}`。ECDSA P-256・SHA-256 で、`node:crypto` の `verify`。
    - 鍵は `keyid` で引き、`expires` が null か、公開日より後のもの。
  - `async function keysMatchPinned(fetchFn: typeof fetch, pinned: RegistryKey[]): Promise<boolean>`
  - `type RegistryKey = { keyid: string; key: string; expires: string | null }`
- 値の取り方:
  - `publishedAt` は `time[version]`。
  - `publisher` は `_npmUser.name` と `_npmUser.trustedPublisher?.id`。
  - `hasProvenance` は `dist.attestations` があるか。
  - `integrity` が lockfile と packument の `dist.integrity` で違えば `{ error }`。

- [ ] **Step 1: 失敗するテストを書く**（鍵は `crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })` でテストの中で作る）
  - 「正しい署名なら true」
  - 「別の版・別の integrity の署名なら false」
  - 「keyid が一覧に無ければ false」
  - 「期限切れの鍵の署名は、期限より後の公開なら false」
  - 「404・500・壊れた JSON・time に版が無い・_npmUser が無い は error を返す（throw しない）」
  - 「lockfile と packument の integrity が違えば error」
  - 「keysMatchPinned は、registry の一覧に固定した一覧に無い鍵があれば false」
- [ ] **Step 2: 赤を見る**
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 緑。壊して落ちることを確かめる**
- [ ] **Step 5: Commit** `feat(automation): registry の公開日・公開した人・署名を npm を使わずに確かめる`

### Task 3: tarball の中のインストール時の動き

**Files:**
- Create: `scripts/automation/deps-tarball.ts`
- Test: `scripts/automation/__tests__/deps-tarball.test.ts`

**Interfaces:**
- Produces:
  - `type InstallHooks = { scripts: string[]; bindingGyp: boolean }`。`scripts` は `preinstall`・`install`・`postinstall`・`prepare` のうち、あるもの。
  - `function installHooksFromTarball(tgz: Buffer, integrity: string): InstallHooks | { error: string }`
    - まず integrity（`sha512-<base64>`）を照らし、違えば error。
    - `zlib.gunzipSync` のあと、tar の 512 バイトの見出しを順に読み、メモリの中だけで扱う（ファイルに書かない）。
    - 1つ目の階層の `package.json` と `binding.gyp` を探す。階層名は `package/` とは限らない。
    - 展開後の大きさが 200MB を超えたら error。
  - `async function fetchInstallHooks(entry: LockEntry, fetchFn: typeof fetch): Promise<InstallHooks | { error: string }>`
    - `entry.resolved` を GET する。Task 1 で registry のものだと確かめ済み。

- [ ] **Step 1: 失敗するテストを書く**（テストの中で `tar` の見出しを組んで tgz を作る小さな関数を書く）
  - 「postinstall があれば scripts に入る」
  - 「スクリプトが無くても binding.gyp があれば bindingGyp が true」
  - 「integrity が違えば error」
  - 「package.json が無い・壊れていれば error」
  - 「階層名が package/ でなくても読める」
- [ ] **Step 2: 赤を見る** / **Step 3: 実装** / **Step 4: 緑と壊す確認**
- [ ] **Step 5: Commit** `feat(automation): tarball の中身でインストール時のスクリプトを確かめる`

### Task 4: 既知の脆弱性

**Files:**
- Create: `scripts/automation/deps-advisories.ts`
- Test: `scripts/automation/__tests__/deps-advisories.test.ts`

**Interfaces:**
- Produces: `async function highAdvisories(pkgs: { name: string; version: string }[], fetchFn: typeof fetch): Promise<{ name: string; version: string; ids: string[] }[] | { error: string }>`
  - POST `https://registry.npmjs.org/-/npm/v1/security/advisories/bulk`、本文は `{ [name]: [version, ...] }`。
  - 返ってきた advisory のうち `severity` が `high`・`critical` のものを、部品ごとに集める。
  - 返す範囲は、渡した版に当たるものだけ。bulk が版で絞らない場合は、Step 0 の結果に従う。

- [ ] **Step 0: 実際の API を1回叩いて、版で絞るかを確かめる**
  - 古い版の `minimatch@3.0.4` と最新版の2つを送り、結果が違うかを見る。
  - 版で絞らないなら、このタスクは「advisory の `vulnerable_versions` に当たるかは判定できないので、advisory があれば人に回す」に切り替える。そのことを設計書の「確かめること」の欄に結果として書く。
- [ ] **Step 1: 失敗するテストを書く**
  - 「high と critical だけを数える」
  - 「API が 500・壊れた JSON なら error」
  - 「空の結果なら空配列」
- [ ] **Step 2〜4: 赤 → 実装 → 緑と壊す確認**
- [ ] **Step 5: Commit** `feat(automation): 更新後の版の既知の脆弱性を registry に問い合わせる`

### Task 5: Actions の部品

**Files:**
- Create: `scripts/automation/deps-actions.ts`
- Test: `scripts/automation/__tests__/deps-actions.test.ts`

**Interfaces:**
- Produces:
  - `type ActionChange = { repo: string; fromSha: string | null; toSha: string }`
  - `function changedActions(baseFiles: Record<string, string>, headFiles: Record<string, string>): { changes: ActionChange[]; problems: string[] }`
    - `uses: owner/repo(/path)?@<40桁>` を集める。
    - `owner/repo` は Global Constraints の正規表現、SHA は `SHA_RE` で確かめる。
    - ハッシュで固定されていない `uses:` は problems に積む。
  - `async function checkActionCommit(c: ActionChange, gh: (path: string) => Promise<unknown>, now: Date): Promise<{ reachable: boolean; ageDays: number } | { error: string }>`
    - `repos/{repo}` で既定のブランチの名前を取る。
    - `repos/{repo}/compare/{toSha}...{default}` の `status` が `ahead`・`identical` なら、その commit は既定のブランチからたどれる。
    - 日数は `repos/{repo}/commits/{toSha}` の `commit.committer.date` から数える。
    - `gh` は `gh api` を包んだ関数で、テストではモックにする。

- [ ] **Step 1: 失敗するテストを書く**
  - 「ハッシュ固定の更新を拾う。`# v3` のようなコメントは無視する」
  - 「タグで指した uses は problems」
  - 「compare が diverged・behind なら reachable が false」
  - 「API の失敗は error」
- [ ] **Step 2〜4: 赤 → 実装 → 緑と壊す確認**
- [ ] **Step 5: Commit** `feat(automation): Actions の部品の commit が上流の既定のブランチからたどれるかを確かめる`

### Task 6: 判定と資料

**Files:**
- Create: `scripts/automation/deps-verdict.ts`
- Test: `scripts/automation/__tests__/deps-verdict.test.ts`

**Interfaces:**
- Consumes: Task 1〜5 の型。
- Produces:
  - `type Row = { subject: string; check: string; ok: boolean; detail: string }`。`subject` は `name@version` か `owner/repo`。`detail` は数値と決まった文だけ。
  - `type Verdict = { sha: string; pass: boolean; rows: Row[]; reasons: string[]; failedChecks: string[] }`
  - `function checkRunsOk(runs: unknown, expected: readonly string[]): { ok: boolean; failed: string[] }`
    - `EXPECTED_CHECKS = ["test", "e2e", "e2e-webkit", "lighthouse"] as const` を export する。
    - 名前ごとに、`app.slug === "github-actions"` のもののうち一番新しいものを見る。無い・`conclusion !== "success"` は failed。
    - ワークフローのパスは、check-run の `check_suite` に `.github/workflows/ci.yml` があるかで見る。取れなければ failed。
  - `function decide(input: { sha: string; npm: NpmFacts[]; actions: ActionFacts[]; problems: string[]; checks: { ok: boolean; failed: string[] }; now: Date }): Verdict`
    - 合否は、すべての Row が ok で、`problems` が空、`checks.ok` のときだけ pass。
    - `NpmFacts`・`ActionFacts` はここで定義する。各フィールドは Task 1〜5 の戻り値のどちらか（成功の値か `{ error }`）。
  - `function renderComment(v: Verdict, opts: { pr: number; prose: string | null; usage: Record<string, string[]> }): string`
    - 決まった順で並べる。
      1. 目印 `<!-- deps-check -->`
      2. 結論
      3. AI の説明（あれば）
      4. 表
      5. 使っているファイル
      6. リンク
      7. `gh pr merge <pr> --merge --match-head-commit <sha>`
      8. 「main が進むと中身は変わりうる」の1文
    - リンクは `https://www.npmjs.com/package/<name>/v/<ver>` だけ。
  - `function neutralizeProse(text: string): string`
    - `@` を `@\u200b` にする。`](`・`<http`・`http://`・`https://` をコード表記か無効な形にする。HTML のタグは外す。600字で切る。
  - `function usageOf(names: string[], files: Record<string, string>): Record<string, string[]>`
    - `from "<name>"`・`from "<name>/…"`・`require("<name>")` を探す。対象は `app/` `components/` `hooks/` `lib/` `scripts/` の `.ts`・`.tsx`。
- 判定の表の確認（Row の `check` の値）:
  - `公開から14日`
  - `公開した人が同じ`。`from` が null なら ok=false で「新しく増えた」。
  - `registry の署名`
  - `インストール時の動きが増えていない`。Task 3 の結果を、前の版と新しい版で比べる。
  - `既知の脆弱性（high 以上）なし`
  - Actions は `既定のブランチからたどれる` と `公開から14日`

- [ ] **Step 1: 失敗するテストを書く**
  - 「まとめた PR で1部品が新しく増えただけでも pass は false。reasons にその部品名が出る」
  - 「Task 2〜5 のどれかが error なら、その Row は ok=false で、detail は『取れなかった』」
  - 「check が skipped・neutral・無い・別の app のものだけ、のどれも failed に入る」
  - 「renderComment は sha と match-head-commit の行を含み、npmjs.com 以外のリンクを含まない」
  - 「neutralizeProse は @user・[x](http://e)・<http://e>・<b>・裸の https://e を無効にする」
  - 「usageOf は `maplibre-gl` で `maplibre-gl-extra` に当たらない」
- [ ] **Step 2〜4: 赤 → 実装 → 緑と壊す確認**
- [ ] **Step 5: Commit** `feat(automation): Dependabot の確認の判定と資料を組み立てる`

### Task 7: 夜のワークフロー（判定・資料・ラベル）

**Files:**
- Create: `scripts/automation/deps-check.ts`（入口。下の手順を順に呼ぶ）
- Create: `scripts/automation/deps-prose.ts`（AI の出力の schema と読み取り。`review-verdict.ts` と同じ形）
- Create: `.claude/automation/deps-summary.md`・`.claude/automation/deps-review.md`
- Create: `.github/workflows/deps-check.yml`
- Test: `scripts/automation/__tests__/deps-check.test.ts`・`scripts/automation/__tests__/deps-prose.test.ts`

**Interfaces:**
- Consumes: Task 1〜6。
- Produces:
  - `function eligiblePrs(prs: unknown, commitsOf: (n: number) => unknown): { number: number; sha: string }[]`
    - 条件: 作成者 `app/dependabot`、`isCrossRepository == false`、全コミットの author の login が `dependabot[bot]` で `verification.verified == true`。
    - 外れた PR は返さず、人が push したものは `{ humanPushed: number[] }` として別に返す。
  - `deps-check.ts` の CLI:
    - `node deps-check.ts evaluate <pr> <sha>`: Verdict の JSON を標準出力に出す。
    - `node deps-check.ts render <verdict.json> <prose.json|-> <pr>`: コメントの本文を出す。
  - `DEPS_PROSE_SCHEMA = { type: "object", additionalProperties: false, required: ["summary"], properties: { summary: { type: "string" } } }`
  - `DEPS_REVIEW_SCHEMA` は `{ consistent: boolean, overclaims: string[] }`。consistent が false か、overclaims が空でなければ、AI の文を外す。
- ワークフローの決まり:
  - 時刻は `cron: "0 20 * * *"`（JST 05:00。`auto-fix.yml` の 03:30 とずらす）と `workflow_dispatch`。
  - `permissions: contents: read`。App のトークンは `actions/create-github-app-token`（`auto-fix.yml` と同じハッシュ）で、`permission-pull-requests: write` と `permission-issues: write` だけ。
  - PR ごとに matrix。`concurrency: deps-pr-${{ matrix.pr }}`。上限は `MAX_PRS = 5`。
  - 手順:
    1. 全部の Dependabot の PR から `ready-to-merge` を外す。
    2. SHA を決める（`gh pr view --json headRefOid`）。
    3. `git fetch origin <sha>` と merge-base を取り、`git show` で lockfile とワークフローのファイルを読む。checkout は main のまま。
    4. check-run を取り、`evaluate` を流す。
    5. Claude で説明を書く（道具は Global Constraints のとおり、`--max-turns 3`、入力は表の JSON だけ）。
    6. 別の Claude でレビューする（同じ設定）。
    7. `render` で本文を作り、`secret-scan.ts` を通してから、App が書いたコメントの中から目印の付いたものを書き換える。無ければ作る。
    8. `headRefOid` が SHA と同じかを確かめてから、pass なら `ready-to-merge` を付け、そうでなければ `needs-human` を付ける。直後にもう一度確かめ、違っていれば外す。
    9. CI の check で落ちたときは、App で Issue を起票する。`needs-human`・`dependencies`・`source:ai` を付ける。本文は、落ちた check の名前（`EXPECTED_CHECKS` のもの）と実行の URL だけ。
  - Claude の実行は `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1"`。settings は `auto-fix-round.yml` のレビュー役と同じ deny を使う。
  - 鍵の一覧が `keysMatchPinned` で食い違ったら、全部の PR を `needs-human` にし、資料に「registry の鍵が変わった」と書く。

- [ ] **Step 1: `eligiblePrs` と schema の読み取りの失敗するテストを書く**
  - 「fork の PR・人が push した PR・未署名のコミットは外す」
  - 「schema に合わない AI の出力は null（AI の文なしで表だけ）」
- [ ] **Step 2〜4: 赤 → 実装 → 緑と壊す確認**
- [ ] **Step 5: `deps-check.ts evaluate` を、手元で開いている #79 と #67 に対して `gh` で流す**
  - Verdict の JSON を目で確かめる（両方ともセキュリティ更新なので、`公開から14日` で落ちる見込み）。
  - あわせて、過去の #25 の head SHA で、まとめた PR が人に回る割合を見る。
- [ ] **Step 6: ワークフローを書き、`actionlint` を通す**
- [ ] **Step 7: Commit** `feat(automation): Dependabot の PR を毎晩確かめて資料とラベルを付ける`

### Task 8: 先頭が変わったらラベルを外すワークフロー

**Files:**
- Create: `.github/workflows/deps-unlabel.yml`

**Interfaces:**
- Consumes: なし（`gh` だけを使う）。

- [ ] **Step 1: 公式ドキュメントで確かめる**
  - Dependabot が起こした `pull_request_target` のトークンで、ラベルを外せるか。
  - 確かめた URL と日付を、ワークフローのコメントと `~/.claude/knowledge/sources.md` に書く。外せないなら、このタスクは飛ばし、設計書に結果を書く。
- [ ] **Step 2: ワークフローを書く**
  - `on: pull_request_target: types: [synchronize, reopened, edited]`
  - `if: github.event.pull_request.user.login == 'dependabot[bot]'`
  - `permissions: pull-requests: write`
  - `concurrency: deps-pr-${{ github.event.pull_request.number }}`
  - checkout しない。外部の action を使わない。
  - 手順は `gh pr edit "$PR" --remove-label ready-to-merge || true` の1つだけ。`PR` は `env` で番号だけを渡す。
- [ ] **Step 3: `actionlint` を通す**
- [ ] **Step 4: Commit** `feat(automation): Dependabot の PR の先頭が変わったら ready-to-merge を外す`

### Task 9: 画面写真・記録・説明

**Files:**
- Modify: `.github/workflows/auto-screens.yml`
  - `if:` に `github.event.pull_request.user.login == 'dependabot[bot]'` を足す（いまの `auto/issue-` の条件と or）。
  - `paths:` に `package-lock.json` を足す。
- Create: `docs/decisions/0013-dependabot-check.md`（決めた人: ユーザーが選んだ3点と、AI が決めた信頼の分け方）
- Modify: `docs/decisions/README.md`（1行）
- Modify: `docs/automation.md`（仕組みの一覧に、夜の Dependabot の確認と、ラベルを外すワークフローを足す）
- Modify: `docs/superpowers/specs/2026-12-05-dependabot-check-design.md`（「確かめること」の結果を書く）

- [ ] **Step 1: 変更し、`actionlint` と `npx prettier --check` を通す**
- [ ] **Step 2: `npm test`・`npm run typecheck`・`npm run lint` を流し、末尾を確かめる**
- [ ] **Step 3: Commit** `docs: Dependabot の確認の決定と仕組みを記録する`

### 終わったあと（計画の外。ユーザーの承認が要る）

- PR を作り、独立レビュー（Opus）と承認ページを通す。
- merge のあと、`workflow_dispatch` で1回流し、#79・#67・#73 に付いた資料を見る。
