# 0018: Azure へのログインを、保存した鍵から OIDC に変える

- 日付: 2026-12-28
- 状態: 採用
- 決めた人: OIDC に変えることはユーザー（AI が勧め、meeting-station で先に通してから選んだ）。細部は AI（下の「AI の判断」）

## 背景

`deploy.yml` は、Azure に入るための長く使える鍵（`AZURE_CREDENTIALS`）を GitHub に保存していた。
リポジトリに書き込める人のワークフローはその鍵を読め、漏れれば取り替えるまで使われる。
Microsoft はこの方式を「Not recommended」と書いている
（[Azure への接続](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure)、2026-12-26 確認）。
同じ変更を [meeting-station](https://github.com/KitagawaFuuga/meeting-station/pull/11) で先に行い、
2026-12-28 の最初のデプロイで、ログインとアプリの更新が通ることを確かめた。

## 選択肢

- 案A: OIDC。実行のたびに使い捨ての証明書で入る。保存する鍵が無く、取り替えも要らない。Azure 側の設定が最初に1回要る
- 案B: 鍵のまま。いま動いているので変える手間は無いが、長く使える鍵が残る

## 決定

案A（ユーザー）。

## 結果

- `AZURE_CLIENT_ID`・`AZURE_TENANT_ID`・`AZURE_SUBSCRIPTION_ID`（鍵ではなく ID）を environment `production` に置く。
  [azure-oidc.md](../azure-oidc.md) の設定を、merge の前に済ませる
- 切り替えて最初のデプロイが通るまで、古い鍵（`AZURE_CREDENTIALS` と Azure 側のサービス プリンシパル）は残す。
  その間は、この変更を戻せば前の形でデプロイできる。版の停止まで確かめてから消す（[azure-oidc.md](../azure-oidc.md) の「確かめる」「前の鍵を消す」）。
  消した後に戻すには、鍵の作り直しも要る
- ログインや権限で落ちても、利用者は前の版のまま（[0003](0003-verify-before-traffic.md)）。ただし切り替え（Promote）の後の片付けで落ちたときは、新しい版が本番になっている
- deploy ジョブは `npm ci` と Playwright も動かすので、依存の部品が悪意のあるものに変わると、同じジョブの中から証明書を頼める。
  鍵の形でも、ログインの後の手順からは同じことができた。版は lockfile、部品はハッシュで固定して減らしている（[0006](0006-supply-chain-hardening.md)）
- GitHub の Deployments にデプロイの記録が残るようになる。切り替え（Promote）の後の手順で落ちると、本番は新しい版でも記録は失敗になる
- Docker Hub のトークンは残る（Docker の OIDC 接続は、Team・Business などの組織向けの契約が要る）

### AI の判断（ユーザーが選んでいないもの）

- 信用する相手は「main ブランチ」ではなく「environment `production`」にした。main では毎晩の自動修正（AI が動く）も走るので、
  ブランチで絞ると、将来そのジョブに `id-token: write` が付いたときに Azure へ入れてしまう。
  `id-token: write` と environment が deploy ジョブにしか無いことは `workflows.test.ts` が見る
- Azure 側の ID は、いまのサービス プリンシパルを使い回さず、ユーザー割り当てマネージド ID を新しく作る。パスワードを持てず、前の形にも戻せる
- ロールは Contributor（リソースグループのほぼ全部）から、コンテナー アプリだけを扱う Container Apps Contributor に狭める。
  meeting-station で確かめたのはアプリの更新まで。流れの切り替え・ラベル・版の停止は、ロールの定義と az のソースでは足りる。実際に通るかは、fare-map の最初のデプロイで確かめる
