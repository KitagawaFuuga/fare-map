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
| 巡回・修正・レビューの Claude | 考えるだけ。修正役は commit まで | 読み取りだけの `github.token` |
| verify（確かめる） | AI が書いたコードのテストとスクリーンショット | シークレットなし |
| publish・起票・finalize（書き込む） | main のスクリプトだけ（`scripts/automation/`） | GitHub App のトークン（実行ごとに1時間で切れる） |
| 人 | merge | 管理者の bypass |

- Claude に渡すのは、所有者と App が書いた Issue・コメントだけ。見えない文字と HTML は除いてから渡す（`build-context.ts`）
- AI の差分が仕組みのファイル（自動化・検証の設定・`CLAUDE.md`・`AGENTS.md`）に触れたら push しない（`check-diff.ts`）
- 巡回の Web 取得は公式ドキュメントのホストだけ（`webfetch-guard.ts`）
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
   修正の実行ログで、Edit のたびに Probity のフックが動いていることを確かめたら、変数 `AUTOMATION_PROBITY_VERIFIED=true` にする。
10. schedule の実行者が人でないと claude-code-action が止まる。Dependabot がワークフローを更新した後の定期実行が通るかを、最初の更新のあとで確かめる。
