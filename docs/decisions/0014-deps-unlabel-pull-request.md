# 0014: Dependabot の PR のラベル外しを pull_request で動かす

- 日付: 2026-12-12
- 状態: 採用（0013 の「`pull_request_target` はラベルを外すだけに使う」を置き換える）
- 決めた人: ユーザーが案A を選んだ

## 背景

`deps-unlabel.yml`（PR の先頭が変わったら `ready-to-merge` を外す）は `pull_request_target` で動かしていた。
GitHub は公開リポジトリの `pull_request_target` を既定の方針で止めていて（2026-12-02 から強制）、全実行が起動時に落ちていた（startup_failure）。
#73 の先頭が変わったとき、ラベルは外れず、夜の確認の再実行で付け直されるまで古い先頭に残った。

出典: https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target（2026-12-12 確認）

## 選択肢

- 案A: トリガーを `pull_request` に変える。Dependabot が起こした実行のトークンは `permissions` で書き込みに広げられる。GitHub の安全の設定は緩めない
- 案B: リポジトリの Actions の方針で、このワークフローと Dependabot にだけ `pull_request_target` を許す。設計は変わらないが、止められている仕組みを明示的に開ける
- 案C: ラベル外しをやめ、夜の確認と merge コマンドの版の固定（`--match-head-commit`）だけにする。古い先頭にラベルが最大1日残る

## 決定

案A。

- フォークの PR でも起きるので、`if` で Dependabot が作ったこのリポジトリのブランチの PR に限る
- `pull_request` は PR のマージ用の commit のワークフローを使うが、Dependabot の PR がこのファイルを変えることはない。PR の木は checkout せず、外部の action も使わない

## 結果

- `pull_request` で Dependabot の実行のトークンが本当に書き込めるかは、マージ後の最初の Dependabot の push で確かめる
- 確かめられないうちは、`--match-head-commit` が古い先頭の merge を止める（#73 で実際に止めた）
