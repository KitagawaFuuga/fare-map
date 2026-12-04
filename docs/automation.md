# 開発の自動化

問題を見つけてから PR のレビューが終わるまでを AI が進め、merge だけを人が押す仕組み。
設計は `docs/superpowers/specs/2026-11-29-dev-automation-design.md`、決定の経緯は `docs/decisions/0009-automated-development.md` と `0010-require-approval-for-merge.md`。

## 流れ

| いつ | ワークフロー | すること |
|---|---|---|
| 土曜 22:00（JST） | `auto-patrol.yml` | 観点を1つ選び（7つを週ごとに順番）、根拠と出典のある問題を最大3件 Issue にする |
| 毎日 03:30（JST） | `auto-fix.yml` | Issue を1件選んで直し、draft の PR を出し、別の AI がレビューする。重要な指摘が無く必須チェックが通れば `ready-to-merge` |
| 毎月1日 | `dora.yml` | AI の PR の merge 率を、種類ごとに集計する |

## 誰が何を書き込むか

| 役 | 動かすもの | 持つ権限 |
|---|---|---|
| 巡回・レビューの Claude | 読むだけ（書き込みの道具も Bash も無い。巡回は `npm run lint`・`typecheck` だけ） | 読み取りだけの `github.token`、Claude のトークン |
| 修正の Claude | 直すまで（commit はワークフローが行う）。テストはサンドボックス（bubblewrap と環境変数の消去）の中で動かす | 読み取りだけの `github.token`、Claude のトークン |
| PR の CI（`ci.yml`）・`auto-screens.yml` | AI が書いたコードのテスト（必須チェック）と、変更前後のスクリーンショット | シークレットなし。キャッシュも PR の範囲 |
| publish・起票 | main のスクリプトだけ（`scripts/automation/`）。ブランチのコードは動かさない | GitHub App のトークン（実行ごとに1時間で切れる） |
| pick・finalize | ラベルとコメントと、draft を外すことだけ | `github.token`（issues・pull-requests の書き込み）。draft を外す操作だけは `github.token` では権限エラーになるので、App のトークン（contents・pull-requests の書き込み。`gh pr ready` にだけ使う）で行う |
| 人 | merge | 管理者の bypass |

残るリスク: 修正の Claude は、AI が書いたテストを Claude のトークンのあるジョブ（main の範囲）で動かす。
サンドボックスと、フックの元（`scripts/hooks`・`node_modules`・`.claude`・`.git`）を書き換えさせない決まりで抑えているが、
完全な隔離ではない。本番のイメージのビルドは Actions のキャッシュを使わないので、ここから本番には届かない（[0011](decisions/0011-no-actions-cache-for-image.md)）。

- Claude に渡すのは、所有者と App が書いた Issue・コメントだけ。見えない文字と HTML は除いてから渡す（`build-context.ts`）
- AI の差分が仕組みのファイル（自動化・検証の設定・`CLAUDE.md`・`AGENTS.md`）に触れたとき、2進のファイル（画像など。行数で測れず、レビューの AI も読めない）を変えたときは push しない（`check-diff.ts`）
- 巡回の Web 取得は公式ドキュメントのホストだけ（`webfetch-guard.ts`）
- Claude には作業ディレクトリの外を読ませも書かせもしない（`blockReadsOutsideWorkingDirectories`・`blockWritesOutsideWorkingDirectories`）。中の `.git` と実行用の `_temp` も読ませない（Action が読み取りのトークンを `.git/config` に書くため）。
  Read の deny はサンドボックスの中の git にも効くので、修正役は git を使わず、commit はワークフローが行う（メッセージは修正役が `.automation-out/commit-msg.txt` に書く）。
  commit の前に、作業ツリーと `.git` に git のフィルタ（`filter=`）の指定が無いかを見る。あれば、サンドボックスの外でコマンドが動くので commit せずに人に回す
- フック（Probity・`guard-shell-writes.ts`）はサンドボックスの外で動き、サンドボックスはリポジトリの中（`node_modules`・`scripts/hooks`・`probity.config.ts`）に書ける。
  そこで修正のジョブでは、Claude が動く前に main の版を `$RUNNER_TEMP/hooks-home` に写し、フックはそこから動かす（`.claude/settings.json` の `AUTOMATION_HOOKS_HOME`）。
  Probity の判定役が使う Claude のトークンは、そこにファイルで置く。`_temp` は Claude の道具には Read の deny で、サンドボックスには `sandbox.filesystem` の `denyRead`・`denyWrite` で閉じる。
  サンドボックスで本当に閉じているかは、修正役が流す `npm test` の中の検査（`sandbox-probe.test.ts`）が毎回確かめ、要約欄に結果を出す。読めた・書けたときは commit せずに人に回す（トークンを作り直す）。Claude の実行が終わったらトークンは消す。
  Probity は `files` の型を設定ファイルの場所を基準に当てるので、写した先ではリポジトリを指すように型を付け替えた包み（`probity.config.mjs`）を読ませる。
  フックはサンドボックスの外で動き、どのファイルでも読める。Probity は対象のファイルを読んで判定役に渡し、その答えは修正役に返るので、
  Probity の前に包み（`probity-runner.ts`）で、対象がリポジトリの外やシンボリックリンク越しでないかを見て止める。Probity が起動できないときも止める。
  確認から Probity が読むまでのあいだに差し替えられないよう、修正役にはバックグラウンドの実行（`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`）とサブエージェント（`Task`・`Agent`）を渡さず、
  Probity の後に対象までの道（各段の inode）が変わっていないかを見直す。基準は `CLAUDE_PROJECT_DIR` で、入力の `cwd` がそれと違うときや対象が相対パスのときは止める。
  ワークフローが `.automation-out` の中身を読む前に、シンボリックリンクが無いかを見る
  `Read(//home/**)` のような deny は、リポジトリ（`/home/runner/work/...`）まで塞ぐので使わない
- 拒否された道具の呼び出し（Bash はコマンドも）は実行の要約欄に出る。修正の変更が無かったときは、AI の最後の報告を Issue のコメントに引用する（どちらも secret-scan を通してから）
- ファイルを読む道具（Read・Grep・Glob）が1回でも拒否されたら、巡回は起票せずに失敗し、レビューは人に回す（中身を見ないまま「問題なし」と返すのを防ぐ）
- AI が書いた文章（差分・commit・PR の本文・所見・レビューの指摘）は、公開する前にトークンが混ざっていないかを見る（`secret-scan.ts`）
- 自分の PR かどうかは、作成者が App で、ブランチがこのリポジトリのものかで決める（fork の同じ名前のブランチと取り違えない。`find-pr.ts`）
- merge には承認1件が要る。App は承認も bypass もできない

## ラベル

| ラベル | 意味 |
|---|---|
| `priority:high` / `medium` / `low` | 優先度。自動修正はこの順に選ぶ |
| `auto:next` | 所有者の指定。次の自動修正で最優先に直す。人に回した Issue をもう一度任せるときにも付ける |
| `needs-human` | 自動では進めない。理由は PR か Issue のコメントにある |
| `auto:failed` | 自動修正が1回失敗した。2回続くと `needs-human` |
| `ready-to-merge` | レビューと必須チェックが通った。merge は人が押す |
| `source:ai` / `source:human` | 誰が起票したか |
| `type:*`、`bug`、`dependencies`、`documentation` | 種類 |

## 止め方

repository variable `AUTOMATION_PATROL_ENABLED` / `AUTOMATION_FIX_ENABLED` を `false` にするか消す（`true` のときだけ動く）。
Actions の画面でワークフローを無効にしても止まる。

## 利用者がやること（最初に1回）

1. GitHub App を作る（Settings → Developer settings → GitHub Apps → New）。
   - 権限: Contents・Pull requests・Issues が Read and write、Checks と Metadata が Read。**Workflows は付けない**（AI がワークフローを書き換えられないように）
   - Webhook は無効。インストール先は fare-map だけ
2. リポジトリのシークレットに `AUTOMATION_APP_CLIENT_ID`（App の Client ID）と `AUTOMATION_APP_PRIVATE_KEY`（秘密鍵の中身）を登録する。
   変数 `AUTOMATION_APP_SLUG` に App の slug（URL の名前）を登録する。
3. 手元で `claude setup-token` を実行し、出たトークンをシークレット `CLAUDE_CODE_OAUTH_TOKEN` に登録する（1年で切れる。登録した日を控えておく）。
4. 変数 `AUTOMATION_MODEL` は任意（未設定なら `opus`）。
5. `gh auth refresh -s project` のあと Project を作り、組み込みの自動化を画面で有効にする。
   - 自動追加: `is:issue label:source:ai,source:human`
   - Item closed → 完了、Pull request merged → 完了、Pull request linked to issue → PR レビュー中
   - 列は 未着手／PR レビュー中／完了。merge 待ちは `ready-to-merge` で絞った表示で見る
6. ラベルを作る: `node scripts/automation/setup-labels.ts`
7. 変数 `AUTOMATION_PATROL_ENABLED=true`・`AUTOMATION_FIX_ENABLED=true` で動き出す。
   最初は Actions の画面から手動で1回ずつ流して、起票・PR・レビュー・ラベルを確かめる。
8. 使った量は各実行の要約欄に出る（トークン数・ターン数）。Pro の枠は5時間ごとと週の上限があり、手作業と同じ枠を使う。
   手作業に響くなら `AUTOMATION_MODEL=sonnet` にするか、修正を止める。
9. 最初は、`lib/` `app/` `components/` `hooks/` を変える修正はすべて人に回る（TDD の強制の Probity が CI の Claude で動くか、まだ確かめていないため）。
   修正の実行の要約欄に「Probity: 呼ばれた N 回・止めた M 回」が出る（`AUTOMATION_HOOKS_HOME/probity.jsonl` に書かれたフックの記録から作る）。
   止めた行には、理由の出どころ（判定・判定役の失敗・規則の失敗・Probity の失敗）が付く。失敗は認証や設定の読み込みで判定まで届かなかったことを表す。
   判定役の失敗のうち決まった文言でないものは「判定」に見えるので、理由の文も読む。
   2026-12-04 の #77 では、フックは呼ばれたが、環境変数の消去でトークンが消えて判定役が「Not logged in」になり、全部止まった。
   `lib/` を変える修正で、呼ばれた回数が 0 でなく、止めた行が「判定」だけ（失敗が無い）であることを確かめたら、変数 `AUTOMATION_PROBITY_VERIFIED=true` にする。
10. schedule の実行者が人でないと claude-code-action が止まる。Dependabot がワークフローを更新した後の定期実行が通るかを、最初の更新のあとで確かめる。
