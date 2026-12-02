# 0010: merge に承認1件を要るようにする

- 日付: 2026-11-29
- 状態: 採用
- 決めた人: ユーザー（AI の提案を承認）

## 背景

開発の自動化（0009）で、AI が GitHub App のトークンで branch を push し、PR を作るようになる。
ruleset「main を守る」は承認の数が 0 で、必須チェック（`test`・`e2e`）が通れば誰でも merge できる。
merge はそのまま本番デプロイなので、App のトークンが漏れたり AI が手順を外れたりすると、人の判断を通らずに本番に出る経路が残る。

計画の1回目の独立レビューは「承認1件が必要」と報告し、AI はそれを確かめずに計画に書いた。
2回目の独立レビューが誤りを見つけ、`gh api repos/KitagawaFuuga/fare-map/rulesets/25770948` で 0 を確かめた。

## 選択肢

- 案A: 今のまま。App のトークンを、AI のコードを動かさないジョブでだけ作ることで守る。トークンが漏れたときは merge まで届く
- 案B: 承認を1件必須にする。管理者（Repository admin）は今も bypass（`pull_request` モード）に入っているので、
  所有者は自分の PR や Dependabot の PR をこれまでどおり merge できる。App は承認も bypass もできないので merge できない
  （0001 の案C で問題にした「自分の PR を承認できない」は bypass で解ける）

## 決定

案B。merge を人の判断に限ることが自動化の前提で、それをトークンの扱いだけに頼らず、GitHub の設定で強制するため。

## 結果

- App のトークンでは merge できない。merge は所有者の bypass か承認のあとだけ
- 所有者の merge は、画面では「bypass して merge」の確認が1つ増える
- 設定はファイルに残らない。効いているかは次で確かめる:
  `gh api repos/KitagawaFuuga/fare-map/rulesets/25770948 --jq '.rules[] | select(.type=="pull_request") | .parameters.required_approving_review_count'`（`1` なら有効）
