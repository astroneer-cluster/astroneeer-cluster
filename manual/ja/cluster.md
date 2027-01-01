# ノードとストレージ

[English](../en/cluster.md) · [한국어](../ko/cluster.md) · 日本語

サーバーを複数のコンピューターで動かすときや、ワールドを 1 台目のコンピューター以外に置くときに読むページです。コンピューターが 1 台でもゲームファイルを共有できます。[コーディングアシスタント](assistant.md)に任せることもできます。作業ごとに、必要な情報を先にまとめています。

[できること](#できること) · [ストレージを選ぶ](#ストレージを選ぶ) · [ゲームファイルを共有する](#ゲームファイルを共有する) · [ノードを追加する](#ノードを追加する) · [Longhorn をインストールする](#longhorn-をインストールする) · [OpenEBS をインストールする](#openebs-をインストールする) · [新しいサーバーを別のノードやストレージに作る](#新しいサーバーを別のノードやストレージに作る) · [ワールドを移す](#ワールドを移す) · [ノードを削除する](#ノードを削除する) · [ストレージを削除する](#ストレージを削除する)

> `STORAGE_CLASS`、`SERVER_1_NODE`、`--with-settings` には astroctl 0.11.0 以降が必要です。

コマンドでは、WSL を使わない Ubuntu のコンテキストを使います。

```sh
export KUBECONFIG=~/.kube/config ctx=astroneer
```

コーディングアシスタントのように、コマンドごとに新しいシェルが開く場合は、2 つの値を毎回設定し直します。

## できること

- **ノード**は、K3s クラスターに属するコンピューターです。1 台目のノードはインストールスクリプトを実行したコンピューターで、クラスターを制御します。このコンピューターが止まると、サーバーの管理も参加もできません。
- ノードを増やすと、より多くのゲームを動かせます。故障に備える機能ではありません。ノードが故障しても、そのサーバーが別のノードで起動し直すことは**ありません**。
- 複数ノードを構成する場合、どのノードにも、x86_64 で WSL を使わない Ubuntu 24.04 が必要です。すべてのノードが同じプライベートネットワークにある必要があります。WSL では[同じ PC の 2 つ目のディストリビューション](install.md#wsl)だけをノードにでき、インストールスクリプトが追加します。
- K3s v1.35.5、Longhorn 1.13.1、OpenEBS 4.6.2 を、2026-12-26 に Ubuntu 24.04 の仮想マシン 2 台で試しました。ノードを追加して削除し、それぞれのストレージでワールドの作成、バックアップ、復元、移動を確認しました。2 台目のノードでの実際のプレイ、3 台以上のノード、ノードの故障、実際の PC は確認していません。

astroctl 0.18.0 のインストーラーは ARM64 では WSL を使わない Ubuntu 24.04 の単一ノードだけを受け付けます。[ARM64 の試験](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/verification/arm64-orbstack.md)では Ubuntu 24.04 のノード 1 台で、固定ワールドごとに専用の `local-path` ボリュームを使用しました。ARM64 版 WSL、ARM64 の複数ノード、x86_64 と ARM64 の混在クラスター、[API で作成したワールド](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49)は試験対象外です。以下のノードとストレージの手順は x86_64 で使用してください。

## ストレージを選ぶ

astroctl 0.13.0 でインストールすると、各サーバーは専用の永続ボリューム要求 (PVC) を使い、`Astro/Saved` にワールドと設定を保存します。Longhorn を選ぶと、このデータが複数のノードに複製されます。ワールド用のストレージを変えるだけでは、Steam からダウンロードしたゲームファイルはキャッシュされません。

初期設定ではゲームファイルはゲームコンテナ内にあります。同じ Pod 内でも、K3s がゲームコンテナを再起動するとファイルを再度ダウンロードします。`astroctl stop` でサーバーを停止すると Pod が削除されます。次の起動時には、同じノードでも新しい Pod がゲームファイルをダウンロードし、元のワールドを開きます。

| ストレージ | `STORAGE_CLASS` | ワールドの場所 | 選ぶ場合 |
| --- | --- | --- | --- |
| ローカルフォルダー | `local-path` | 1 台のノードの `~/.astroneer/storage`。ゲームもそのノードだけで動きます。 | コンピューターが 1 台の場合や、単純な構成にしたい場合。初期値です。 |
| Longhorn | `longhorn` | 複数のノードにコピーを置きます。ゲームはどのノードでも動かせます。 | ノードが 2 台以上あり、サーバーをノードの間で移したい場合。メモリー、CPU、ネットワークを多く使います。コンピューターが 1 台の場合は利点がなく、試してもいません。 |
| OpenEBS Local PV Hostpath | `openebs-hostpath` | 1 台のノードの `/var/openebs/local`。ゲームもそのノードだけで動きます。 | すでに OpenEBS を使っている場合。ゲームにとって、ローカルフォルダーより良い点はありません。 |
| ほかのストレージ | `kubectl get storageclass` に表示される名前 | ストレージによって異なる | すでに使っている場合。ファイルシステムを持つ `ReadWriteOnce` ボリュームに対応している必要があります。確認していません。 |

- 新しく作るワールドだけに適用されます。今あるワールドは[ワールドを移す](#ワールドを移す)に従ってください。
- コピーはバックアップではありません。ワールドを消したり、ワールドが壊れたりすると、すべてのコピーが同じ状態になります。[バックアップ](operate.md#ワールドのバックアップと復元)は続けてください。

## ゲームファイルを共有する

astroctl 0.13.0 から、既存の静的サーバーを 1 台ずつ切り替えられます。1 つの Job が Steam からビルドをダウンロードして別の PVC に保存します。各ノードはビルドごとに 1 回だけ SSD にコピーし、ゲームはそこからファイルを読みます。各サーバーは元のワールド用 PVC を使い続けます。CLI の更新や `astroctl init` だけでは切り替わりません。

ゲームファイルの共有には、[ゲームイメージ v0.1.0](https://github.com/astroneer-cluster/astro-game-server/releases/tag/v0.1.0) の `sha256:6b148b5ba838d0c57c3ab7271c7a13bf2c32765582de23b67582b4abec56ed1e` を使用している既存のサーバーが必要です。インストール用 Job とゲームのイメージが一致する必要があります。`astroctl updates` に v0.1.1 が表示されても、既存のイメージを維持してください。v0.1.1 を使う新しいサーバーにはこの手順を適用できません。

共有用スクリプトと復旧コマンドは運用者が直接実行します。コーディングアシスタントは現在の構成を読み取り専用で確認し、手順を案内します。

**1. インストールを確認します。** 1 台目で [CLI を更新](astroctl.md#cli-だけをインストールする)します。Bash、`jq`、`sha256sum`、`kubectl` とゲームイメージ v0.1.0 が必要です。上で設定したコンテキスト (WSL では `astro-wsl`) を使います。CLI と Kubernetes が同じ環境を指すことを確認し、`factory` をサーバー ID に置き換えます。API で作成したサーバーは対象外です。

```sh
astroctl --version
astroctl list
kubectl --context "$ctx" -n astro-servers get statefulsets,pvc
cd "$(npm root -g)/@mirolab/astroctl/bundle"
claim=deploy/k3s/overlays/shared-builds/claim.yaml
```

ゲームを起動できるすべてのノードで、SSD に空の専用フォルダー `/var/lib/astroneer/build-cache` を用意します (所有者 `1000:1000`、権限 `0755`)。この `hostPath` の使用を許可し、保存する各ビルドと一時コピーの空き容量を確保します。書き込みは信頼できる準備処理に限ります。

**2. ビルド用 PVC を一度だけ作ります。** 以下のどちらか一方を選びます。先に要求容量 20 GiB とストレージクラスを確認します。`astro-game-builds` がすでにあれば、用途と設定を確認してから再利用してください。

**複数ノード**では [Longhorn](#longhorn-をインストールする) の `ReadWriteMany` と各ノードの NFS クライアント (Ubuntu では `nfs-common`) が必要です。

```sh
kubectl --context "$ctx" create -f "$claim"
```

**ノードが 1 台だけ**なら `local-path` と `ReadWriteOnce` を使えます。インストール Job とビルドを共有するゲームはすべてそのノードで実行します。この構成は実際のクラスターでは未検証です。

```sh
kubectl patch --local -f "$claim" --type=merge \
  -p '{"spec":{"storageClassName":"local-path","accessModes":["ReadWriteOnce"]}}' -o yaml |
  kubectl --context "$ctx" create -f -
```

**3. ビルドを 1 つインストールします。** ゲームのバージョンと Windows デポ `728471` の Steam マニフェスト ID を確認してください。以下は例です。プレビューを確認してから `--apply` を付けて実行します。

```sh
version=1.47.12.0
manifest=7449191566742934384
bash scripts/k3s/shared-builds.sh --context "$ctx" install "$version" "$manifest"
bash scripts/k3s/shared-builds.sh --context "$ctx" install "$version" "$manifest" --apply
kubectl --context "$ctx" -n astro-servers wait --for=condition=complete --timeout=1h "job/install-build-$manifest"
```

完了した Job と ConfigMap を残します。ビルドの選択時にスクリプトが両方を確認します。Job が失敗したらサーバーは現在のビルドのままにして、Job のログを確認してください。

**4. サーバーを 1 台切り替えます。** ほかの管理操作を一時停止し、以下のコマンドを 1 つずつ実行します。参加者がいないことを確認し、ワールドをセーブしてサーバーを停止し、[バックアップ](operate.md#ワールドのバックアップと復元)を取ります。初回の切り戻し用に元の Pod テンプレート (`$template`) を非公開で保管します。停止済みならバックアップから始めます。

```sh
astroctl players factory
astroctl save factory --wait
astroctl stop factory --wait
astroctl backup factory --context "$ctx" --no-save
template=$(mktemp "$HOME/factory-before-switch.XXXXXXXX")
kubectl --context "$ctx" -n astro-servers get statefulset factory -o json |
  jq -e '{uid:.metadata.uid, template:.spec.template}' > "$template"
echo "$template"
bash scripts/k3s/shared-builds.sh --context "$ctx" select "$version" "$manifest" factory
```

バックアップとプレビューの成功を確認してから進みます。サーバー ID とマウント先を確認してください。元の Pod が残っている場合やほかの Pod がワールドの PVC を使っている場合は、終了を待ちます。

```sh
bash scripts/k3s/shared-builds.sh --context "$ctx" select "$version" "$manifest" factory --apply
astroctl start factory --wait --timeout 1500
kubectl --context "$ctx" -n astro-servers logs factory-0 -c prepare-build
astroctl status factory
```

選択したバージョンと開いたワールドを確認してから、次のサーバーで手順 4 を繰り返します。検証済みのコピーが手元にあっても、新しい Pod は元の PVC をマウントする必要があります。

**切り戻し。** サーバーを停止してほかの管理操作を一時停止します。以前の共有ビルドに戻すには、そのバージョンとマニフェストで選択し直します。初回の切り替えを取り消すには、共有前にそのサーバーで保存したファイルのパスを `template` に設定します。後から変更した設定で残すものがないか確認してください。サーバーの Pod とワールド用 PVC を使うほかの Pod がすべて終了したら、Bash で以下を実行します。

```sh
(
  set -euo pipefail
  k=(kubectl --context "$ctx" -n astro-servers)
  patch=$("${k[@]}" get statefulset factory -o json |
    jq -ec --slurpfile old "$template" '
      select(.metadata.uid == $old[0].uid and .metadata.deletionTimestamp == null
        and .spec.replicas == 0 and (.status.replicas // 0) == 0
        and any(.spec.template.spec.initContainers[]; .name == "prepare-build")
        and all($old[0].template.spec.initContainers[]; .name != "prepare-build")) |
      [{op:"test",path:"/metadata/resourceVersion",value:.metadata.resourceVersion},
       {op:"test",path:"/spec/replicas",value:0},
       {op:"replace",path:"/spec/template",value:$old[0].template}]')
  "${k[@]}" get pods -o json | jq -e '
    .items | all(.metadata.name != "factory-0" and
      all(.spec.volumes[]?; .persistentVolumeClaim.claimName != "saved-factory-0"))' >/dev/null
  "${k[@]}" patch statefulset factory --type=json --patch-file /dev/stdin <<< "$patch"
)
```

確認に失敗したら作業を止め、サーバー、テンプレート、PVC の使用状況を確認してください。必要なら対応するワールドのバックアップを復元してから起動します。使用中のビルドは残します。

更新やサーバー追加でインストーラーを再実行する前に、ゲームファイルを共有する停止中の各サーバーで元の Pod テンプレートを復元してください。両方の設定が混在するおそれがあります。`--no-start` を付けてインストーラーを実行し、新しいテンプレートを保管してからビルドを選び直し、起動します。

[2 ノードの試験](https://github.com/astroneer-cluster/astroneeer-cluster/issues/144)で、Steam からのダウンロードが初回の 1 回だけで済むこと、Pod 交換後の再利用、個別のセーブ、同じゲームバージョン内の切り戻しを確認しました。Steam クライアントからの参加と異なるバージョン間の切り戻しは未検証です。

## ノードを追加する

| 情報 | 利用者への質問 | 確認方法 |
| --- | --- | --- |
| 新しいコンピューターのアドレス | プライベート IP アドレスと、そのコンピューターのユーザー名は何ですか? | そのコンピューターで `ip -4 -br addr` |
| 接続 | 1 台目のノードから SSH キーでログインできますか? できなければ手順 1 を行います。 | `ssh -o BatchMode=yes <ユーザー>@<アドレス> true` が質問なしで終わること |
| 1 台目のノードのアドレス | 質問しません。 | `kubectl get nodes -o wide` の `INTERNAL-IP` |
| 名前 | 質問しません。ほかのノードと違う名前が必要です。 | 新しいコンピューターで `hostname`。`sudo hostnamectl set-hostname <名前>` で変えます。 |
| システム | 質問しません。 | `. /etc/os-release; echo $VERSION_ID; uname -m; grep -i microsoft /proc/sys/kernel/osrelease` |
| ほかの用途 | そのコンピューターで K3s、Docker、ほかの Kubernetes を使っていますか? | `ss -lnt` にポート 10250 がないこと |
| 権限 | そのコンピューターの `sudo` はパスワードを求めますか? コーディングアシスタントに任せる場合は、手順 1 のようにそのコンピューターに保存します。チャットには書きません。 | `sudo -n true` が成功すれば、パスワードは不要です。 |

**1. 接続を準備します。** パスワードの入力が必要なので、この手順は利用者が自分で行います。1 台目のノードのターミナルで実行してください。すでにキーがあれば、そのまま使います。

```sh
[ -e ~/.ssh/id_ed25519 ] || ssh-keygen -t ed25519
ssh-copy-id <ユーザー>@<新しいコンピューターのアドレス>
```

コーディングアシスタントに任せる場合は、キーのパスフレーズを空にしてください。パスフレーズ付きのキーは `ssh-agent` を使う場合だけ動作します。

残りの手順をコーディングアシスタントに任せ、新しいコンピューターの `sudo` がパスワードを求める場合は、パスワードをそのコンピューターに保存します。`ssh` でログインして `mkdir -p -m 700 ~/.astroneer` を実行した後、[コーディングアシスタントで管理する](operate.md#コーディングアシスタントで管理する)にあるコマンドを実行してください。

**2. ノードの間のファイアウォールを開きます。** 両方のコンピューターで `sudo ufw status` が `inactive` なら省略します。それ以外の場合は、それぞれのコンピューターで相手のアドレスを入れて実行します。TCP 6443、TCP 10250、UDP 8472 をルーターで外部に公開しないでください。

```sh
sudo ufw allow from <相手のコンピューターのアドレス>
sudo ufw allow from 10.42.0.0/16
sudo ufw allow from 10.43.0.0/16
```

**3. トークンを渡します。** 1 台目のノードで実行します。トークンは画面に表示されず、新しいコンピューターに直接渡ります。トークンがあれば誰でもクラスターに参加できるので、ほかの場所にコピーしないでください。

```sh
sudo cat /var/lib/rancher/k3s/server/node-token | ssh <ユーザー>@<新しいコンピューターのアドレス> 'umask 077; cat > ~/join-token'
echo ~/.astroneer          # 次の手順で使います
k3s --version              # 次の手順で使います
```

**4. 新しいコンピューターを接続します。** 新しいコンピューターで実行します。最初のコマンドは、ワールドを置くフォルダーを作ります。K3s はすべてのノードで同じパスを使うので、このコンピューターのユーザー名が違っていても、手順 3 で表示されたフォルダーをそのまま使います。バージョンも手順 3 で表示されたものを使います。すべてのノードで同じバージョンが必要です。

```sh
sudo install -d -m 700 -o "$(id -un)" <手順 3 のフォルダー>
sudo install -D -m 600 ~/join-token /etc/rancher/k3s/join-token && rm ~/join-token
curl -fsSL https://get.k3s.io -o k3s-install.sh
sudo env INSTALL_K3S_VERSION=v1.35.5+k3s1 K3S_URL=https://<1 台目のノードのアドレス>:6443 \
  K3S_TOKEN_FILE=/etc/rancher/k3s/join-token sh k3s-install.sh agent
```

**5. 1 台目のノードで確認します。** 1 分ほどで、新しいノードが `Ready` になります。

```sh
kubectl wait --for=condition=Ready node/<名前> --timeout=120s
kubectl get nodes -o wide
```

`Ready` にならない場合は、新しいコンピューターで `sudo journalctl -u k3s-agent -n 50 --no-pager` を見ます。コンピューターの間のファイアウォール、同じ名前のコンピューター、間違ったアドレスがよくある原因です。

## Longhorn をインストールする

| 情報 | 利用者への質問 | 初期値 |
| --- | --- | --- |
| コピーの数 | ワールドを何台のコンピューターに置きますか? | ノードの数、最大 3。下のファイルでは 2 です。 |
| 容量 | 質問しません。Longhorn は、コピーを置くノードごとにサーバー 1 台あたり 5 GiB を確保し、ディスクの 30% を空けておきます。 | すべてのノードで `df -h /var/lib` |

**1. すべてのノードを準備します。** 1 台目のノードも含みます。`/var/lib` のファイルシステムは ext4 か XFS である必要があります。

```sh
sudo apt-get install -y open-iscsi
sudo systemctl enable --now iscsid
df -T /var/lib
```

**2. 1 台目のノードでインストールします。** K3s には、このようなプログラムをインストールする機能があります。次の内容を 1 台目のノードの好きなフォルダーに `longhorn.yaml` として保存し、2 つの数字をコピーの数に変えます。

```yaml
apiVersion: helm.cattle.io/v1
kind: HelmChart
metadata:
  name: longhorn
  namespace: kube-system
spec:
  repo: https://charts.longhorn.io
  chart: longhorn
  version: 1.13.1
  targetNamespace: longhorn-system
  createNamespace: true
  valuesContent: |-
    persistence:
      defaultClass: false
      defaultClassReplicaCount: 2
    defaultSettings:
      defaultReplicaCount: 2
```

```sh
kubectl apply -f longhorn.yaml
```

**3. 確認します。** 10 分ほどかかることがあります。すべての Pod が `Running`、すべてのノードの `READY` と `SCHEDULABLE` が `True` になり、`longhorn` クラスがあることを確認します。

```sh
kubectl get pods -n longhorn-system
kubectl get nodes.longhorn.io -n longhorn-system
kubectl get storageclass longhorn
```

## OpenEBS をインストールする

Local PV Hostpath だけをインストールします。利用者には、本当に必要かどうかだけを確認します。[ストレージを選ぶ](#ストレージを選ぶ)を見てください。

1 台目のノードで、次の内容を `openebs.yaml` として保存します。

```yaml
apiVersion: helm.cattle.io/v1
kind: HelmChart
metadata:
  name: openebs
  namespace: kube-system
spec:
  repo: https://openebs.github.io/openebs
  chart: openebs
  version: 4.6.2
  targetNamespace: openebs
  createNamespace: true
  valuesContent: |-
    engines:
      local:
        lvm:
          enabled: false
        zfs:
          enabled: false
      replicated:
        mayastor:
          enabled: false
    loki:
      enabled: false
    alloy:
      enabled: false
```

```sh
kubectl apply -f openebs.yaml
kubectl get pods -n openebs                  # 数分後に Running
kubectl get storageclass openebs-hostpath
```

## 新しいサーバーを別のノードやストレージに作る

`~/.astroneer/.env` に[新しいサーバーのほかの設定](assistant.md#サーバーの追加)と一緒に次の行を追加し、その説明のとおりにインストールスクリプトをもう一度実行します。

```ini
SERVER_2_NODE=astro-2
STORAGE_CLASS=longhorn
```

- `SERVER_2_NODE` には、`kubectl get nodes` に表示される名前を書きます。ワールドが 1 台のノードに結び付くストレージで意味があります。Longhorn では、ゲームを動かすノードを Kubernetes が選びます。WSL ではこの設定を使えません。
- `STORAGE_CLASS` は、この行がファイルにある間、今回と次回以降の実行で新しく作るすべてのワールドに適用されます。今あるワールドはそのままです。
- ストレージやノードがない場合、インストールスクリプトはサーバーを変える前に停止し、使える名前を表示します。

```sh
kubectl get pv -o custom-columns='WORLD:.spec.claimRef.name,STORAGE:.spec.storageClassName,NODE:.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].values[0]'
```

ワールドごとのストレージとノードを表示するコマンドです。`<none>` は、ワールドがノードに結び付いていないという意味です。サーバーの設定ファイルはワールドと同じ場所にあります。1 台目のノードの `~/.astroneer/storage` にない場合、[ゲーム設定](settings.md)はゲームの **Server Admin** メニューで変えてください。

## ワールドを移す

バックアップを使って、ワールドを別のストレージやノードに移します。`--with-settings` を付けると、設定、パスワード、管理者も一緒に移ります。移している間、サーバーは停止します。複数のサーバーを移すときは、1 台のすべての手順を終えてから次のサーバーを始めてください。

| 情報 | 利用者への質問 | 確認方法 |
| --- | --- | --- |
| サーバー | どのサーバーを移しますか? | `astroctl list` |
| 移す先 | どのストレージまたはノードに移しますか? | `kubectl get storageclass`、`kubectl get nodes` |
| サーバーの番号 | 質問しません。 | `cat ~/.astroneer/setup/servers.env` |
| 設定ファイル | 足りない値だけを質問します。キーとパスワードは、利用者がチャットではなくファイルに入力します。元のワールドを削除した後、手順 3 でインストールスクリプトを実行するので、手順 1 の前に確認します。 | [実行のたびに必要な設定](assistant.md#作業ごとに必要な情報) |
| ゲームイメージ、CPU、メモリー | 質問しません。新しいサーバーは初期値で作られるので、手順 2 の前に書き留めます。 | `kubectl -n astro-servers get statefulset <ID> -o jsonpath='{.spec.template.spec.containers[?(@.name=="game")].image}{" "}{.spec.template.spec.containers[?(@.name=="game")].resources}{"\n"}'` |
| 時間 | サーバーを最大 30 分間停止してもかまいませんか? | `astroctl players <ID>` |
| 承認 | バックアップした後、元のワールドを削除します。かまいませんか? | 必須 |

例では、番号が 1 の `factory` サーバーを移します。

**1. 停止してバックアップします。** サーバーがすでに停止していれば、最初のコマンドは省略します。最後のコマンドは、バックアップの内容を表示するだけです。

```sh
astroctl stop factory --wait
astroctl backup factory --context $ctx --file ~/.astroneer/backup/factory-move.tar.gz &&
  astroctl restore factory --context $ctx --file ~/.astroneer/backup/factory-move.tar.gz --with-settings
```

バックアップが成功し、一覧のセーブと日付が正しい場合だけ続けてください。ファイルがすでに存在すると表示された場合は、以前の移動で作ったバックアップで、古いワールドが入っています。その場合は、この手順のすべてのコマンドで新しいファイル名を使ってください。

**2. 元のワールドを削除します。** バックアップがなければ元に戻せません。

```sh
kubectl -n astro-servers delete statefulset factory
kubectl -n astro-servers delete pvc saved-factory-0
```

**3. 新しい場所に作ります。** `~/.astroneer/.env` に `STORAGE_CLASS` を書きます。ノードを変えるには `SERVER_1_NODE` を書きます。次に、インストール済みのバージョンのインストールスクリプトを、ゲームを起動せずに実行します。`factory` の空のワールドを作り、ほかのサーバーはそのまま残します。[ゲームイメージ](operate.md#ゲームイメージの交換)や [CPU とメモリーの要求量](operate.md#ゲームのリソース要求量)を変えていた場合は、手順 4 の前に設定し直してください。

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/download/astroctl-v$(astroctl --version)/ubuntu-setup.sh
ASTROCTL_LANG=ja bash ubuntu-setup.sh --yes --no-start
```

**4. ワールドを戻してサーバーを起動します。** 手順 3 で決めた名前とパスワードも、バックアップのものに変わります。

```sh
astroctl restore factory --context $ctx --file ~/.astroneer/backup/factory-move.tar.gz --with-settings --apply
astroctl start factory --wait --timeout 1500
astroctl saves factory
```

手順 2~4 で失敗しても、バックアップにすべて残っています。原因を直して手順 3 から続けてください。サーバーに参加してワールドを確認するまで、バックアップを消さないでください。新しい場所は[ワールドごとのストレージを表示するコマンド](#新しいサーバーを別のノードやストレージに作る)で確認します。

## ノードを削除する

自分で追加したコンピューターだけが対象です。WSL のノード 2 は、[削除スクリプト](install.md#削除)がノード 1 と一緒に削除します。

| 情報 | 利用者への質問 | 確認方法 |
| --- | --- | --- |
| ノード | どのコンピューターを外しますか? 1 台目のノードは外せません。 | `kubectl get nodes` |
| そのノードのワールド | それぞれのワールドをどこに移しますか? それとも削除してもかまいませんか? | [ワールドごとのストレージを表示するコマンド](#新しいサーバーを別のノードやストレージに作る) |
| 時間 | そのノードのサーバーを停止してもかまいませんか? `playit-agent` や `astro-router-relay` がそのノードにある場合は、すべてのサーバーの接続が少しの間切れます。Playit を使わない場合、リレーは常に最初のノードで動きます。 | `kubectl get pods -A -o wide --field-selector spec.nodeName=<名前>` |

ワールドを移さずに削除するには、[サーバーを 1 台削除する](astroctl.md#サーバーを-1-台削除する)を参照してください。先にストレージが対応しているか確認してください。

**1. ワールドを移します。** そのノードに結び付いたワールドを[ワールドを移す](#ワールドを移す)の手順で移します。そのノードで動いているほかのサーバーは `astroctl stop <ID> --wait` で停止します。

**2. Longhorn を使っている場合だけ: コピーを移します。** ノードが 2 台なら、先にすべてのボリュームのコピーを 1 つに減らします。最後のコマンドに、そのノードのコピーが表示されなくなるまで待ちます。

```sh
for volume in $(kubectl -n longhorn-system get volumes.longhorn.io -o name); do
  kubectl -n longhorn-system patch "$volume" --type=merge -p '{"spec":{"numberOfReplicas":1}}'
done
kubectl -n longhorn-system patch nodes.longhorn.io <名前> --type=merge \
  -p '{"spec":{"allowScheduling":false,"evictionRequested":true}}'
kubectl -n longhorn-system get replicas.longhorn.io -o wide
```

**3. クラスターからノードを外します。**

```sh
kubectl drain <名前> --ignore-daemonsets --delete-emptydir-data --timeout=300s
kubectl delete node <名前>
```

**4. そのコンピューターで K3s を削除します。**

```sh
sudo /usr/local/bin/k3s-agent-uninstall.sh
```

**5. サーバーを起動し直します。** 手順 1 で停止したサーバーを `astroctl start <ID> --wait --timeout 1500` で起動します。

そのコンピューターに `sudo` のパスワードを保存した場合は、そこで `rm ~/.astroneer/.env` を実行して削除してください。

[ノードを追加する](#ノードを追加する)の手順 4 で作ったフォルダーは、そのコンピューターに残ります。Longhorn や OpenEBS を使った場合は、`/var/lib/longhorn` や `/var/openebs` も残ります。必要なワールドがないことを確認してから削除してください。`ufw` を使っている場合は、追加したルールも削除します。

## ストレージを削除する

Longhorn や OpenEBS がインストールされていると削除スクリプトが動かないので、先に削除します。

| 情報 | 利用者への質問 | 確認方法 |
| --- | --- | --- |
| ストレージのワールド | ローカルフォルダーに移しますか? それともバックアップして削除しますか? | [ワールドごとのストレージを表示するコマンド](#新しいサーバーを別のノードやストレージに作る) |
| ほかの用途 | ほかのプログラムもこのストレージを使っていますか? | `kubectl get pvc -A` |

ワールドを移さずに削除するには、[サーバーを 1 台削除する](astroctl.md#サーバーを-1-台削除する)を参照してください。先にストレージが対応しているか確認してください。

**1.** [すべてのワールドを移します](#ワールドを移す)。`STORAGE_CLASS` には `local-path` を書きます。`kubectl get pvc -A` に、削除するストレージクラスが表示されなくなるまで続けます。

**2.** Longhorn を削除します。2 つ目のコマンドは数分かかることがあります。

```sh
kubectl -n longhorn-system patch settings.longhorn.io deleting-confirmation-flag --type=merge -p '{"value":"true"}'
kubectl -n kube-system delete helmchart longhorn
kubectl delete namespace longhorn-system
```

OpenEBS は次のように削除します。

```sh
kubectl -n kube-system delete helmchart openebs
kubectl delete namespace openebs
```

**3.** 何も残っていないことを確認します。データのフォルダー `/var/lib/longhorn` と `/var/openebs` は、ノードに残ることがあります。

```sh
kubectl get namespaces
kubectl get storageclass
```

[すべて削除](install.md#削除)する前に、ワールドを `astroctl backup` でバックアップするか、`local-path` に移してください。削除スクリプトがバックアップするのはローカルフォルダーのワールドだけで、ワールドが別の場所にあると停止します。
