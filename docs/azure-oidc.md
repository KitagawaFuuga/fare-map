# Azure に鍵なしで入る設定（OIDC）

デプロイ（`deploy.yml`）は、Azure の鍵を GitHub に保存しない。実行のたびに GitHub が使い捨ての証明書を出し、
Azure がそれを確かめて中に入れる。Azure に「このリポジトリの environment `production` だけを信用する」と1回だけ教えておく。
この形にした理由は [0018](decisions/0018-azure-oidc.md)。

## 前提

- リソースグループとコンテナー アプリができている（[README](../README.md) の「デプロイ」）
- `az login` と `gh auth login` が済んでいる。Azure でロールを割り当てられる権限（所有者など）がある

## 手順（PowerShell）

**`deploy.yml` を main に入れる前に行う。** environment が無いままデプロイが動くと、GitHub が制限の無い `production` を自動で作り、
main 以外のブランチからも Azure に入れる形になりうる。

上から順に実行し、赤いエラーが出たらそこで止まる（PowerShell は失敗しても次の行へ進む）。出てくる値はどれも ID で、鍵ではない。
別のリポジトリで使うときは、最初の4行と、`deploy.yml` のアプリ名・リソースグループ名を変える。

```powershell
$repo = "KitagawaFuuga/fare-map"
$rg   = "fare-map-rg"
$id   = "fare-map-deploy"
$loc  = "japaneast"

# 1. GitHub に environment を作り、main からしか使えないようにする
gh api -X PUT "repos/$repo/environments/production" -F "deployment_branch_policy[protected_branches]=false" -F "deployment_branch_policy[custom_branch_policies]=true"
gh api -X POST "repos/$repo/environments/production/deployment-branch-policies" -f name=main -f type=branch
gh api "repos/$repo/environments/production/deployment-branch-policies" --jq ".branch_policies[].name"   # main だけが出なければ先へ進まない

# 2. デプロイ専用の ID を作る（パスワードを持たない）
az identity create --name $id --resource-group $rg --location $loc
$clientId    = az identity show --name $id --resource-group $rg --query clientId -o tsv
$principalId = az identity show --name $id --resource-group $rg --query principalId -o tsv

# 3. このリソースグループのコンテナー アプリだけを触れるようにする
$rgId = az group show --name $rg --query id -o tsv
az role assignment create --assignee-object-id $principalId --assignee-principal-type ServicePrincipal --role "Container Apps Contributor" --scope $rgId

# 4. environment production のデプロイだけを信用する
$prefix = gh api "repos/$repo/actions/oidc/customization/sub" --jq .sub_claim_prefix
$prefix   # repo:<owner>@<ID>/<repo>@<ID> の形で出れば正常。空なら先へ進まない
az identity federated-credential create --name github-production --identity-name $id --resource-group $rg --issuer "https://token.actions.githubusercontent.com" --subject "${prefix}:environment:production" --audiences "api://AzureADTokenExchange"

# 5. ID を3つ登録する（--env を付ける。付けないとリポジトリ全体に入る）
gh secret set AZURE_CLIENT_ID       --repo $repo --env production --body $clientId
gh secret set AZURE_TENANT_ID       --repo $repo --env production --body (az account show --query tenantId -o tsv)
gh secret set AZURE_SUBSCRIPTION_ID --repo $repo --env production --body (az account show --query id -o tsv)
```

## 確かめる

`deploy.yml` を変えて main に入れると、デプロイが自動で始まる。次の手順が全部通ること。

- Login to Azure
- Pin traffic to the serving revision → Create candidate revision → Promote candidate
- Deactivate previous revision。**失敗してもデプロイは成功の表示になる**ので、この手順にエラーが出ていないことと、
  動いている版が1つだけであることを `az containerapp revision list -n fare-map -g fare-map-rg -o table` で確かめる

落ちたときの見方:

- 手順2で「プロバイダーが登録されていない」: `az provider register -n Microsoft.ManagedIdentity --wait`
- ログインで「No matching federated identity record found」: 登録した直後は反映待ちでも出るので、まず数分待ってもう一度動かす。それでも出るなら、エラー文の subject と手順4で登録したものを見比べる
- Pin で「The containerapp 'fare-map' does not exist」、またはどこかで「AuthorizationFailed」: アプリが消えたのではなく、手順3の割り当てが届いていない。
  反映には最大10分かかるので、待ってもう一度動かす。まだ出るなら、エラー文の action 名を見てロールを見直す

## 前の鍵を消す

上の確認が全部済んでから行う。消した後に前の形へ戻すには、鍵の作り直しも要る。

1. `gh secret delete AZURE_CREDENTIALS --repo KitagawaFuuga/fare-map`
2. 前のサービス プリンシパルの、`fare-map-rg` への Contributor の割り当てを消す（`az role assignment list -g fare-map-rg -o table` で探す）
3. そのアプリ登録を消す（`az ad app delete --id <アプリの ID>`）

## やめる・作り直す

先に `fare-map-deploy` のロールの割り当てを消し、そのあと `az identity delete --name fare-map-deploy --resource-group fare-map-rg` を実行する
（逆にすると、持ち主のいない割り当てが残る）。これで GitHub から Azure に入れなくなる。取り替えの必要な鍵は無い。
