# 0016: 止める役のフックが壊れたときは、通さずに止める

- 日付: 2026-12-26
- 状態: 採用
- 決めた人: ユーザーが案A を選んだ。`guard-shell-writes.ts` の終了コードを変えることは、案A を効かせるために AI が決めた

## 背景

PreToolUse のフックは、終了コード 1・起動の失敗・時間切れのとき、既定では道具の実行を止めない。
Probity と `guard-shell-writes.ts` が壊れると、TDD の確認が無いまま編集が通る。
`guard-shell-writes.ts` は、中で起きたエラーも stderr に出すだけで 0 で終わっていた。

出典: https://code.claude.com/docs/en/hooks（2026-12-26 確認）

## 選択肢

- 案A: `.claude/settings.json` の2つのフックに `"onFailure": "block"` を付ける。壊れている間は編集やシェルが止まる
- 案B: 今のまま通す。作業は止まらないが、確認が抜けたことに気づきにくい

## 決定

案A。`guard-shell-writes.ts` は、エラーのとき 1 で終わる。

## 結果

- Claude Code v2.1.295 以降が要る。古い版では今までどおり通る見込み
- 新しい worktree では、`npm i` を済ませるまで `Edit`・`Write` が止まる（Probity が `node_modules` にあるため）
- フックの作業フォルダがこのリポジトリの外にあるときも、`npx --no-install probity` が見つからず、`Edit`・`Write` が止まる
- 時間切れは既定の 600 秒のまま。フックが固まると、止まるまで最大10分待つ
- CI の修正役はフックを全部止めているので変わらない（[0015](0015-tdd-evidence-instead-of-probity-in-ci.md)）。巡回の Bash（`npm run lint`・`typecheck`）は、見張りが壊れると止まる
