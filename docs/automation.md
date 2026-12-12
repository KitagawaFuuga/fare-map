# 開発の自動化

問題を見つけてから PR のレビューが終わるまでを AI が進め、merge だけを人が押す仕組み。
設計は `docs/superpowers/specs/2026-11-29-dev-automation-design.md`、決定の経緯は `docs/decisions/0009-automated-development.md` と `0010-require-approval-for-merge.md`。

## 流れ

| いつ | ワークフロー | すること |
|---|---|---|
| 土曜 22:00（JST） | `auto-patrol.yml` | 観点を1つ選び（7つを週ごとに順番）、根拠と出典のある問題を最大3件 Issue にする |
| 毎日 03:30（JST） | `auto-fix.yml` | Issue を1件選んで直し、draft の PR を出し、別の AI がレビューする。重要な指摘が無く必須チェックが通れば `ready-to-merge` |
| 毎日 05:00（JST） | `deps-check.yml` | Dependabot の PR を確かめ、資料（コメント1件）を付ける。通れば `ready-to-merge`、引っかかれば `needs-human`。1晩に最大5件、古い順（残りは実行の要約欄の「見送り」に載る） |
| PR の先頭が変わったとき | `deps-unlabel.yml` | Dependabot の PR に push があったら `ready-to-merge` を外す（PR の木は checkout せず、ラベルを外すだけ） |
| 毎月1日 | `dora.yml` | AI の PR の merge 率を、種類ごとに集計する |

### Dependabot の PR の確認

変数 `AUTOMATION_DEPS_ENABLED` が `true` のときだけ動く（既定は止めてある。下の「止め方」）。設計は `docs/superpowers/specs/2026-12-05-dependabot-check-design.md`、決定は [0013](decisions/0013-dependabot-check.md)。

- 確認は PR ごとに、シークレットの無い場所で行う。夜のジョブは npm を動かさず、PR の木も checkout しない（lockfile とワークフローは `git show` で読むだけ）
- 合否は固定のスクリプトが決める。AI が書くのは資料の2〜3文だけで、無害化してコードブロックに入れ、別の AI が読み直す。載せなかったときは、読み直しで止まった・読み直しが済まなかった・作れなかったのどれかを1行で書く
- 判定の表は、落ちた行だけを出し、合格の行は折りたたむ。公開した人が変わったときは前後の名前を書く。lockfile の別の場所に入った同じ部品・同じ版は1行にまとめる
- merge は資料に載せる `gh pr merge <N> --merge --admin --match-head-commit <sha>` で行う。承認1件が必須なので所有者は `--admin` で merge する。判定した先頭に固定できるのはこのコマンドを使ったときだけで、画面の merge ボタンでは固定されない
- 画面の写真（`auto-screens.yml`）は Dependabot の PR でも撮る。このワークフローはシークレットも書き込み権限も使わない（`npm ci`・Playwright・`upload-artifact` だけ）ので、Dependabot の `pull_request` の読み取りだけのトークンで足りる

残るリスク:

- `contents: write` のトークンを持つ者が、contents API で Dependabot に見えるコミット（author が `dependabot[bot]`、committer が `web-flow`、verified）を作れる。この設計の想定の外
- 同梱（`inBundle`）の lockfile の項目には resolved と integrity が無いので、それを含むまとめた PR は必ず人に回る。過去の #25 では 53 件中 9 件（17%）が人に回り、多くはこれが理由
- Actions の確認は、部品の中で使う別の部品と Docker イメージは見ない
- Actions のコミットの古さは、コミット自身が名乗る日付で測る
- push の後、`deps-unlabel.yml` が動くまでは、古い先頭に `ready-to-merge` が残りうる。`--match-head-commit` があるので、別の先頭を merge することはない
- 1晩に確かめるのは最大5件（古い順）。残りは見送りとして実行の要約欄にだけ載り、資料（コメント）には載らない。その夜は `ready-to-merge` が外れたままになる
- 資料のコメントは画面の写真の実行にリンクしない。画面に関わる更新は、人が PR の checks から `auto-screens` を開いて見る
- 来歴（provenance）の署名の中身は確かめていない。資料のリポジトリはすべて「名乗っているリポジトリ（未確認）」で、来歴は有無だけを書く
- list ジョブで App のトークンを作れなかった夜は、古い `ready-to-merge` を外せない。次に成功する夜まで残る（`--match-head-commit` で別の先頭は merge されない）

## 誰が何を書き込むか

| 役 | 動かすもの | 持つ権限 |
|---|---|---|
| 巡回・レビューの Claude | 読むだけ（書き込みの道具も Bash も無い。巡回は `npm run lint`・`typecheck` だけ） | 読み取りだけの `github.token`、Claude のトークン |
| 修正の Claude | 直すまで（commit はワークフローが行う）。テストはサンドボックス（bubblewrap と環境変数の消去）の中で動かす | 読み取りだけの `github.token`、Claude のトークン |
| PR の CI（`ci.yml`）・`auto-screens.yml` | AI が書いたコードのテスト（必須チェック）と、変更前後のスクリーンショット | シークレットなし。キャッシュも PR の範囲 |
| publish・起票 | main のスクリプトだけ（`scripts/automation/`）。ブランチのコードは動かさない | GitHub App のトークン（実行ごとに1時間で切れる） |
| pick・finalize | ラベルとコメントと、draft を外すことだけ | `github.token`（issues・pull-requests の書き込み）。draft を外す操作だけは `github.token` では権限エラーになるので、App のトークン（contents・pull-requests の書き込み。`gh pr ready` にだけ使う）で行う |
| Dependabot の夜の確認（`deps-check.yml`） | main のスクリプトだけ。判定・資料のコメント・`ready-to-merge`/`needs-human`・CI が落ちたときの Issue。Claude は読むだけで2〜3文を書く | `github.token`（読み取りだけ）、Claude のトークン、App のトークン（pull-requests・issues の書き込み。Claude の手順のあとに作る） |
| Dependabot の PR のラベル外し（`deps-unlabel.yml`） | `ready-to-merge` を外すだけ。checkout しない | `github.token`（pull-requests の書き込みだけ） |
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
- 修正役のコマンドは必ずサンドボックスで動かす（`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` が強制する。念のため `sandbox.allowUnsandboxedCommands: false` も置く）。バックグラウンドの実行（`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`）と
  サブエージェント・Monitor（`Task`・`Agent`・`Monitor`）は渡さない。修正役のコードが、サンドボックスの外で動くフックや後ろの手順と同時に動かないようにするため。
  ワークフローが修正役の書いた `.automation-out` を読む前に、シンボリックリンクが無いかを見る（あれば、または中を調べられなければ、読まずに人に回す。ハードリンクは見分けられない）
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
| `needs-human` | 自動では進めない。理由は PR か Issue のコメントにある。巡回の所見の「変えるファイル」に仕組みのファイル（`check-diff.ts` の保護対象）があれば、起票のときに付ける |
| `auto:failed` | 自動修正が1回失敗した。2回続くと `needs-human` |
| `ready-to-merge` | レビューと必須チェックが通った。merge は人が押す |
| `source:ai` / `source:human` | 誰が起票したか |
| `type:*`、`bug`、`dependencies`、`documentation` | 種類 |

## 止め方

repository variable `AUTOMATION_PATROL_ENABLED` / `AUTOMATION_FIX_ENABLED` / `AUTOMATION_DEPS_ENABLED`（Dependabot の PR の夜の確認）を `false` にするか消す（`true` のときだけ動く）。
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
7. 変数 `AUTOMATION_PATROL_ENABLED=true`・`AUTOMATION_FIX_ENABLED=true`・`AUTOMATION_DEPS_ENABLED=true` で動き出す。
   最初は Actions の画面から手動で1回ずつ流して、起票・PR・レビュー・ラベルを確かめる。
8. 使った量は各実行の要約欄に出る（トークン数・ターン数）。Pro の枠は5時間ごとと週の上限があり、手作業と同じ枠を使う。
   手作業に響くなら `AUTOMATION_MODEL=sonnet` にするか、修正を止める。
9. `lib/` `app/` `components/` `hooks/` を変える修正はすべて人に回る。Probity のフックは CI でも呼ばれるが、環境変数の消去でトークンが消え、
   判定役が「Not logged in」で全部止まる（2026-12-04、#77）。トークンは渡さないと決めた（[0012](decisions/0012-no-token-for-probity-in-ci.md)）ので、
   `AUTOMATION_PROBITY_VERIFIED` は false のままにする。
   修正の実行の要約欄に「Probity: 呼ばれた N 回・止めた M 回」が出る（`PROBITY_LOG` に書かれたフックの記録から作る）。
   止めた行には、理由の出どころ（判定・判定役の失敗・規則の失敗・Probity の失敗）が付く。判定役の失敗のうち決まった文言でないものは「判定」に見えるので、理由の文も読む。
10. schedule の実行者が人でないと claude-code-action が止まる。Dependabot がワークフローを更新した後の定期実行が通るかを、最初の更新のあとで確かめる。
