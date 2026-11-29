# 0009: 問題の発見から PR のレビューまでを AI に任せる

- 日付: 2026-11-29
- 状態: 採用
- 決めた人: ユーザー（実行基盤・自動で直す範囲・GitHub App・往復の回数・モデル）と AI（下の「AI の判断」）

## 背景

開発を AI で全自動にする段階 (4)。(1) main の保護（0001）、(2) デプロイ前後の確認（0002・0003）、(3) ミューテーションテスト（0004）は済んでいる。
問題を見つけるところから、原因の特定、修正、PR、レビューの終わりまでを AI に進めさせ、人は merge だけを押したい。
条件は費用をかけないこと。今後のアプリすべてに広げるので、まず fare-map で動かして確かめる。

## 選択肢

- 案A: GitHub Actions ＋ Claude のサブスクの OAuth トークン（`CLAUDE_CODE_OAUTH_TOKEN`）。公開リポジトリの Actions は無料、Claude は Pro の枠。管理を GitHub に集められ、ワークフローを置くだけで他のリポジトリに広げられる
- 案B: Claude のクラウド定期実行（routines）。サブスクの枠で動くが試験提供で、1時間より短い間隔は不可
- 案C: GitHub Agentic Workflows（gh-aw）。AI は読むだけで書き込みは別のジョブ、という作りが組み込まれている。ただし Claude はサブスクの OAuth トークンに非対応で、API キー（従量課金）が要る（FAQ、v1.2.2）
- 案D: API キーで claude-code-action を動かす。費用がかかる

## 決定

案A。費用がかからず、GitHub で管理でき、広げやすい。gh-aw の考え方（AI は読むだけ、書き込みは決まった手順）は案A の中で自分で組む。

ユーザーが決めたこと:
- 範囲は「見つける → Issue → 原因 → 修正 → PR → レビュー完了」。merge は人。AI が起票した Issue も承認を待たずに直す
- 見つける観点は全部。起票は根拠と出典のあるものだけ（デザインは Apple HIG などの公開された基準で確実に直すべきもの）
- 巡回は週1回、修正は毎晩1件。レビュー2回・直し1回。モデルは Opus
- 書き込みは GitHub App のトークン。merge には承認1件が要る（0010）
- 参考にした記事から、検証の分離・draft の PR・スクリーンショット・差分300行・断られた理由の再利用・merge 率の集計・Dependabot の14日待ちを入れる

AI の判断:
- **書き込みのトークンと AI のコードを同じジョブに置かない**。修正役（Claude のトークンはあるが書き込みのトークンは無い）が commit したものを、
  push するジョブは main のスクリプトだけで確かめて push する（AI のコードが `$GITHUB_ENV` や git のフックに細工して、App のトークンを盗めないように）。
  AI が書いたコードのテストは PR の CI（必須チェック、PR の範囲）とスクリーンショットの `auto-screens.yml` に任せ、自動化のワークフローでは動かさない
  （schedule は main の範囲で動くので、ここで動かすと main の範囲の Actions キャッシュを汚せる。0011）。
  修正役の Claude が動かすテストだけは残るので、サンドボックス（bubblewrap と環境変数の消去）に入れ、フックの元（`scripts/hooks`・`node_modules`・`.claude`・`.git`）を書き換えさせない
- **Claude には `--permission-mode default` を明示した**。claude-code-action の既定の auto モードでは `--allowedTools` が上限にならない（docs/usage.md）
- **他人の書き込みは Claude に渡さない**。誰を信用するかはプロンプトではなくスクリプト（`build-context.ts`・`pick-issue.ts`）で決め、見えない文字と HTML を除いてから渡す
- **仕組みのファイル（自動化・検証の設定・`CLAUDE.md`・`AGENTS.md`）に触れる差分は push しない**（AI が自分のレビュー役や検査を書き換えられないように）
- **巡回の Web 取得は公式ドキュメントのホストだけ**。許可ルールだけでは組み込みの文書ドメインを止められないので、フック（`webfetch-guard.ts`）で強制する
- **Claude に作業ディレクトリの外を読ませない**（素の `Read` は外まで許すので `Read(*)` にし、`/proc` などを deny）。AI が書いた文章は公開する前にトークンを探す（`secret-scan.ts`）
- **自分の PR かは、作成者と head のリポジトリで決める**（`gh pr list --head` は fork の同じ名前のブランチにも一致する。`find-pr.ts`）
- **Project の状態はラベルと Project の組み込みの自動化で表す**。個人所有の Project は GitHub App で操作できると公式に書かれておらず（PAT が推奨）、書き込みのトークンを増やしたくないため。列は5つから3つ（未着手／PR レビュー中／完了）にし、merge 待ちはラベル `ready-to-merge` で見る
- **既定は止まった状態**（変数を `true` にしたときだけ動く）。TDD の強制（Probity）が CI の Claude で動くと確かめるまでは、`lib/` などの変更を人に回す（変数 `AUTOMATION_PROBITY_VERIFIED`）
- 仕組みと、利用者がやることは `docs/automation.md`

参考にした記事と、どの決まりにつながったか:
- Spotify（Honk）: AI が触れない検証を回す → PR の CI の必須チェックを待ってから ready-to-merge、レビューで範囲の逸脱を止める
- Anthropic（長時間のエージェント）: 単体テストだけで済ませやすい、1回1つ → 画面の変更は E2E、1回1件
- Ramp（Inspect）: 変更を証明させる → 前後のスクリーンショット
- GitHub Next（Continuous AI）: 小さく具体的な仕事 → 観点にドキュメントのずれと足りないテスト、merge 率の集計
- Mitchell Hashimoto: 同じ誤りを二度させない → 断られた理由を次の巡回と修正に渡す
- Addy Osmani: レビューで判断するのは必要性 → PR の先頭に「なぜ必要か」、300行まで
- GitHub のエージェントの安全原則: 書き込み権限者の文章だけ、見えない文字を除く
- Simon Willison（lethal trifecta）・martinfowler.com: 信用できない入力・秘密・外への通信を1つの AI にそろえない → 巡回の通信先の制限、修正役に Web を渡さない

## 結果

- 毎晩1件、ready-to-merge か needs-human の付いた PR（または Issue）が届く。止まるときは必ずラベルとコメントが付く
- 費用は増えないが、Pro の枠を手作業と取り合う。各実行の要約欄に使った量（トークン数・ターン数）を出し、数週見て回数を決める。Pro の枠は5時間ごとと週の上限がある（https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan）
- 残るリスク: 巡回で読んだ公式ページや、検索結果の題名に仕込まれた指示が、AI の起票を経て翌晩の修正に届く可能性。修正役に Web を渡さないこと・差分の検査・人の merge で受け止める
- 残るリスク: 修正役の Claude が動かすテストは、Claude のトークンのあるジョブで動く。サンドボックスとフックの元の保護で抑えるが、完全な隔離ではない。漏れたら `claude setup-token` で作り直す
- 実際に動くかは、利用者の準備（App・シークレット・Project）と merge のあとで手動実行して確かめる。actionlint は手元で動かせず、YAML の読み込みと `bash -n` と finalize の模擬で代えた
