# 自動修正の TDD を、あとから「赤→緑」で確かめる

- 日付: 2026-12-14
- 決めた人: 方式はユーザー（AI が4案を並べ、推奨案を選んだ）。細部は AI（下に「AI の判断」と書いたもの）

## なぜ

毎晩の自動修正（`auto-fix-round.yml`）は、アプリ本体（`lib/` `app/` `components/` `hooks/`）を直せていない。

- 修正役の中で Probity（TDD を強制するフック）が動くが、判定役の AI が「Not logged in」で落ち、Edit が全部止まる
  （CI では `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` がフックの環境から Claude のトークンを消すため）
- 決定 0012 で「トークンは渡さない」と決めた。そのため `check-diff.ts --tdd-guard` が、アプリ本体を変える修正を全部人に回している
- 結果、巡回が見つけたアプリ本体の Issue（#84〜#86 など）は、AI が直し始めても途中で止まって人に回る

トークンを AI の近くに置かずに、「テストが先にあり、そのテストが変更を捕まえている」ことを保証したい。

## 目標

- 自動修正の PR がアプリ本体を変えるときは、「足したテストが、直す前のコードでは落ち、直した後のコードでは通る」ことを、
  AI の外の決まった手順が機械的に確かめる。確かめられなければ merge の前に止まる（人に回る）
- Claude のトークンを、AI が書いたコードが動く場所に一切置かない（決定 0012 の考えはそのまま）
- 自動修正がアプリ本体の Issue を直して draft の PR まで出せるようにする

## やらないこと

- 手元の開発（ユーザーのセッション）の Probity は変えない。手元では今まで通り動く
- 「過剰な実装をしていないか」の機械的な検査はしない。レビュー役の AI（`review.md`）に任せる
- 人が出す PR には、この検査をかけない（リファクタリングなど、赤のテストが作れない正しい変更があるため）
- meeting-station への反映は、この PR が merge されたあとに別にやる（meeting-station の PR #7 はまだ fare-map の今の形）

## 設計

### 1. 修正役の中では Probity を動かさない

`auto-fix-round.yml` の fix ジョブが Claude に渡す設定（`$RUNNER_TEMP/settings.json`）に `"disableAllHooks": true` を足す。
この設定は claude-code-action の `settings:` 入力で渡し、action がユーザー設定（`~/.claude/settings.json`）に混ぜる（`--settings` の引数ではない）。
公式ドキュメント（https://code.claude.com/docs/en/hooks の「Disable or remove hooks」）によれば、プロジェクトの設定に
`"disableAllHooks": false` があればそちらが勝つ。今は `.claude/settings.json` に値が無いので効き、`.claude/` は check-diff が AI から守る。
効かなくなったら修正役の編集が止まるだけで、PR は人に回る（安全側に倒れる）。
個別のフックだけを止める手段は無い（同ページ）ので、`guard-shell-writes` も一緒に止まる。
CI ではあとで赤→緑を確かめるので、シェルからの書き換えを止める理由も無くなる（AI の判断）。

あわせて、Probity の記録（`PROBITY_LOG`、`probity-summary.ts` の要約）は fix ジョブから外す。

### 2. PR の CI に「赤→緑」のジョブを足す

新しいワークフロー `.github/workflows/tdd-evidence.yml`（job 名 `tdd-evidence`）を足す。

- `ci.yml` には入れない。`ci.yml` は全ブランチの push でも動くので、push 側で skip された同じ名前のチェックが同じ SHA に付き、
  pull_request 側の失敗と並んでしまう（必須チェックをどちらで満たすかが曖昧になる）。新しいワークフローは `on: pull_request` だけにする（AI の判断）
- job は head のブランチ名が `auto/` で始まるときだけ中身を動かす。それ以外の PR では skip する
  （skip した必須チェックは GitHub では通ったものとして扱われるので、人の PR と Dependabot の PR を止めない）
- PR の範囲で動くので、シークレットは無く、Actions のキャッシュも PR の範囲に閉じる（main の範囲を汚さない。決定 0011 と同じ考え）
- `permissions: contents: read`、`persist-credentials: false`。`fetch-depth: 0` で PR の head の SHA を checkout する（merge commit は使わない）。
  base は `github.event.pull_request.base.sha` との merge-base

手順（新しいスクリプト `scripts/automation/tdd-evidence.ts` が判定する。CI はそれを呼ぶだけ）:

1. 差分のファイルを3つに分ける
   - 単体テスト: `__tests__/` の下の `*.test.ts`（`*.slow.test.ts` を含む。`vitest.config.ts` の `include` と同じ範囲）
   - 画面のテスト: `e2e/` の下の `*.spec.ts`（Playwright）
   - 実装: アプリの挙動を変えるファイルのうち、テストでないもの。`lib/` `app/` `components/` `hooks/`（`check-diff.ts` の `TDD_DIRS`）に加えて、
     `data/` と `public/` も含める（運賃のデータの直しも、挙動を変える修正なので証拠を求める。AI の判断）。
     `__tests__/` と `e2e/` の下の補助ファイル（`e2e/helpers.ts` など）はテスト側に数える
2. 実装の変更が無ければ、何もせず通す（テストや文書だけの PR）
3. 実装の変更があるのに、単体テストも画面のテストも変わっていなければ、落とす（「テストが無い」）
4. 緑: head のまま、変更したテストを流す（単体は `npx vitest run <ファイル>`、画面は `npx playwright test <ファイル>` を
   `chromium` と `mobile-chrome` の project で。どちらの project がどのファイルを拾うかは `playwright.config.ts` のまま）。1つでも落ちたら落とす（「テストが通らない」）
5. 赤: 実装のファイルだけを base の版に戻す（head で足したファイルは消す、消したファイルは戻す）。テストと補助ファイルは head のまま。
   画面のテストがあるときは、ビルドだけは**全部の変更を base に戻した木**で行い（head のテストが base の実装を import して
   型検査で壊れないように）、そのあと実装でない変更を head に戻す。ビルドは `playwright.config.ts` の webServer に任せず、
   自前で `next build` → `next start` して `E2E_BASE_URL` で Playwright に渡す。**ビルドが壊れたら赤に数えず検査を落とす**
   （「直す前のコードがビルドできない」。人に回る）。そのうえで同じテストを流し、**どれか1つが落ちる**ことを確かめる。
   全部通ってしまったら落とす（「テストが変更を捕まえていない」）
   - 落ちたと数えるのは、テストの実行が0でない終わり方をしたとき。まだ無い関数を import して読み込めない、も赤に数える
     （TDD の正当な赤で、手元の Probity も同じ扱い。AI の判断）。時間切れと、テストを起動できない（コマンドが見つからない等）は
     赤に数えず、検査を落とす
6. 結果を、ジョブの要約欄に出す（判定と理由、流したテストの一覧、赤と緑それぞれの結果）

`npm ci` は1回（head の lockfile）。`package.json` などは `check-diff.ts` が守っているので、自動修正の PR では変わらない。
画面のテストがあるとビルドが2回（赤と緑）走るので、ジョブの時間の上限は 45 分にする（AI の判断）。

`components/` `app/` `hooks/` には単体テストが無く、`vitest` は Node の環境で `.ts` しか読まない。
そのため画面の修正（#84〜#86 のような Issue）は、画面のテスト（`e2e/`）で赤→緑を示すことになる。

### 3. 自動修正の流れにつなぐ

- `publish` ジョブの `check-diff.ts` から `--tdd-guard` を外し、`AUTOMATION_PROBITY_VERIFIED` の変数も使わなくする
  （アプリ本体の修正も draft の PR として出す）
- `auto-fix.yml` の finalize は、すでに「PR の必須チェックが全部通ったら ready-to-merge、通らなければ人に回す」を行っている。
  これに加えて、`tdd-evidence` を**名前で必ず待ち**、成功（pass）でなければ人に回す。skip も人に回す（0015）。
  ruleset への登録（手作業）に頼ると、登録前のあいだ赤→緑を見ないまま ready-to-merge が付くため（AI の判断）。
  手で merge するときの守りとして、`tdd-evidence` を main の ruleset の必須チェックにも足す（ユーザーが手順書に従って足す）
- `fix.md`（修正役への指示）に、「アプリ本体を変えるときは、先に落ちるテストを書く。CI が直す前のコードで落ちることを確かめる」と書く

### 4. 記録

- 決定 0015 を書く（0012 を見直したもの。0012 の状態を「0015 で置き換えた」に変える）
- `docs/automation.md` の Probity の節、`AUTOMATION_PROBITY_VERIFIED` の説明、ruleset の手順（必須チェックに `tdd-evidence`）を直す
- メモ `probity-ci-not-logged-in` を更新する

## 残るリスク

- この検査は「AI が TDD を守ったか」を見るもので、AI がわざと欺く場合の守りではない。
  赤と緑は同じジョブで続けて流すので、AI が書いたテストは1回目の痕跡を2回目に持ち越せる（目印のファイルなど）。
  ただ、わざと欺くなら、実装の中身を読んで落ちるテストを書く方がずっと簡単で、赤と緑を別のランナーに分けてもそれは防げない。
  欺く修正を止めるのは、レビュー役の AI と、merge に要るユーザーの承認（決定 0010）。分けると手間とビルドが増えるだけなので、1つのジョブにする（AI の判断）
- このジョブは PR の範囲で動き、シークレットも main の範囲のキャッシュも無いので、欺かれても漏れるものは無い
- テストの質は機械では見られない。直す前に落ちさえすれば、意味の薄いテスト（実装の文字列を見るなど）でも通る。レビュー役の AI が見る
- 赤の判定は「どれか1つでも落ちる」。テストの1件が変更と関係ない理由（環境）で落ちても赤に数える。緑で全部通ることを確かめているので、
  「head では通るのに base で落ちる」理由は、ほぼ実装の差に限られる
- `auto/` で始まるブランチなら誰の PR でも検査されるが、ブランチを作れるのは書き込み権限のある人と App だけ

## AI の判断（ユーザーが選んでいないもの）

- 検査の置き場所を自動修正のワークフローの中ではなく PR の CI にした（main の範囲で AI のコードを動かさないため）。
  `ci.yml` ではなく、`pull_request` だけで動く別のワークフローにした
- 対象を `auto/` のブランチの PR に絞った
- 赤と緑を1つのジョブで流す（「残るリスク」の1つめ）
- `data/` と `public/` も実装に数えた
- まだ無い関数の import で落ちるのも赤に数え、赤のビルドの失敗と時間切れは赤に数えない
- finalize が `tdd-evidence` を名前で待つ（ruleset の登録を待たずに効く）
- `__tests__/` と `e2e/` の下の補助ファイルをテスト側に数えた
- 画面のテストは Chromium だけで赤→緑を見る（WebKit は既存の CI の `e2e-webkit` が別に見る）
- ジョブの時間の上限を 45 分にした
