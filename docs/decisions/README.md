# 設計判断の記録

選択肢が2つ以上あった決定を、1件1ファイルで残す。コードと git log からは
「何をしたか」は読めても「なぜ他の案にしなかったか」は読めないため。

ファイル名は `NNNN-短い英語の名前.md`。一度書いた記録は書き換えず、判断を
変えたときは新しい番号で書いて、古いほうの状態を「NNNN で置き換え」にする。

## 書式

```markdown
# NNNN: 決めたこと（1行）

- 日付: YYYY-MM-DD
- 状態: 採用 / NNNN で置き換え
- 決めた人: ユーザー / AI

## 背景

何に困っていたか。

## 選択肢

- 案A: 内容。良い点と悪い点
- 案B: 内容。良い点と悪い点

## 決定

選んだ案と理由。

## 結果

これで何が変わるか。引き受けた欠点。
```

## 一覧

- [0001: main は CI が通った変更だけを受け付ける](0001-protect-main.md)
- [0002: デプロイの前にも E2E を走らせる](0002-e2e-before-deploy.md)
- [0003: 新しい版は確かめてから本番に流す](0003-verify-before-traffic.md)
- [0004: テストの検出力をミューテーションテストで測る](0004-mutation-testing.md)
- [0005: 作り方の要約をリポジトリに置いて公開する](0005-development-notes-in-repo.md)
- [0006: CI と配信の守りを固める](0006-supply-chain-hardening.md)
- [0007: 計算で作る特定運賃を、距離の誤差を直したコードで作り直して同じ PR に入れる](0007-regenerate-computed-fares.md)
- [0008: アクセシビリティ・表示速度・DORA の指標を測る](0008-quality-measurements.md)
- [0009: 問題の発見から PR のレビューまでを AI に任せる](0009-automated-development.md)
- [0010: merge に承認1件を要るようにする](0010-require-approval-for-merge.md)
- [0011: 本番のイメージのビルドで Actions のキャッシュを使わない](0011-no-actions-cache-for-image.md)
- [0012: 自動修正の中の Probity には Claude のトークンを渡さない](0012-no-token-for-probity-in-ci.md)
- [0013: Dependabot の PR は毎晩確かめて資料を付け、落ちても AI に直させない](0013-dependabot-check.md)
- [0014: Dependabot の PR のラベル外しを pull_request で動かす](0014-deps-unlabel-pull-request.md)
- [0015: 自動修正の TDD は、CI の中の Probity をやめて、あとから「赤→緑」で確かめる](0015-tdd-evidence-instead-of-probity-in-ci.md)
- [0016: 止める役のフックが壊れたときは、通さずに止める](0016-block-when-hooks-fail.md)
- [0017: 運賃の段階の色を、橙から濃い紫へ色相も変わる7色にする](0017-bracket-colors-contrast.md)
- [0018: Azure へのログインを、保存した鍵から OIDC に変える](0018-azure-oidc.md)
- [0019: 出発駅の欄は combobox にし、候補の一覧はボタンの並びのまま残す](0019-combobox-with-button-list.md)
- [0020: スマホのシートのつまみの押せる範囲を、高さ 48px にして畳んだシートに収める](0020-sheet-handle-target-size.md)
- [0021: effect や地図のイベントから最新の props を読むときは useEffectEvent を使う](0021-use-effect-event-for-latest-props.md)
