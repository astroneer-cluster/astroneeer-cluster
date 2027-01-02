# astroctl コマンド

[English](../en/astroctl.md) · [한국어](../ko/astroctl.md) · 日本語

`astroctl` はゲームサーバーを管理するコマンドです。インストールスクリプトでサーバーを作った場合は、すでにインストールとログインが済んでいます。このページでは、別のコンピューターで使う方法とすべてのコマンドを説明します。普段の使い方は[運用](operate.md)にあります。

## 端末でコマンドを選ぶ

端末で引数なしの `astroctl` を実行します。番号または名前で操作を選び、必要な値とオプションを入力して実行するコマンドを確認します。`>` と `<` でページを切り替え、`0` で戻り、`?` でヘルプを表示し、`q` で終了します。操作が 1 つ終わるとシェルに戻ります。

コマンドを直接入力しても、現在の手順と経過時間を表示します。起動や停止の完了まで確認するには `--wait` を付けます。メニューでは標準で選択されています。出力のリダイレクトや `--json` では対話画面を省略します。

スクリプトで JSON を読む場合は `--json` を指定します。省略すると、出力をリダイレクトした場合も読みやすい形式で表示します。保存要求が待機中の場合は操作 ID と完了まで確認するコマンドを表示します。

## CLI だけをインストールする

Node.js 22.14 以降が必要です。

```sh
npm install -g @mirolab/astroctl
astroctl --version
astroctl init
```

`init` は設定フォルダーを作り、[コーディングアシスタント用のファイル](operate.md#コーディングアシスタントで管理する)を準備します。フォルダーは `--home`、`ASTRONEER_HOME`、`~/.astroneer` の順に決まります。更新するときも同じコマンドを実行してください。インストールスクリプトで作った環境では `sudo env PATH="$PATH" npm install -g @mirolab/astroctl@latest && astroctl init` を使います。

npm は CLI と同梱ツールを更新します。インストールしたユーザーで同じ設定フォルダーを指定して `astroctl init` を実行すると、アシスタントの指示とスキルが更新されます。保持された編集済みのファイルは手動で変更を取り込み、新しいセッションを始めてください。既存のサーバーを切り替えるには[ゲームファイルを共有する](cluster.md#ゲームファイルを共有する)の手順に従ってください。

ヘルプ、結果、エラーの表示言語は、インストール先の非公開の `.env` ファイルで `ASTROCTL_LANG` に `ja`、`en`、`ko` のいずれかを指定します。インストール先は `--home`、`ASTRONEER_HOME`、`~/.astroneer` の優先順で決まります。CLI はシンボリックリンクを無視し、言語設定だけを読み取ります。空欄の場合はシステムの言語に従い、対応していない言語では英語になります。

現在のシェルでファイルの設定より優先する言語を指定するには、次のコマンドを実行します。

```sh
export ASTROCTL_LANG=ja      # en, ko, ja
```

## 更新の確認

`astroctl updates` はインストール済みの CLI と npm の最新安定版を比較します。`--context` を付けると、K3s で設定したイメージをプロジェクトの確認済みリリース一覧と比較します。API、コントローラー、リレーを個別に確認し、停止中のサーバーも含めてサーバーごとにチェッカーとゲームのイメージを調べます。

```sh
astroctl updates
astroctl updates --context astroneer
astroctl --json updates --context astroneer
```

WSL では `astro-wsl` を使います。端末で `astroctl cluster status --context astroneer` を実行しても更新の案内が表示されます。このとき公開リリース情報を最長 6 時間保存して使います。すぐに再確認するには `astroctl updates` にコンテキストを指定してください。確認だけで更新が適用されることはありません。

JSON の `available` は新しいリリースがあること、`installed` はインストール済みのバージョンが最新かそれより新しいことを示します。`unknown` のバージョンは個別に確認します。`unavailable` や `errors` にエラーが出た場合は、ネットワークと Kubernetes の権限を確認してから再実行します。

CLI は [CLI だけをインストールする](#cli-だけをインストールする)の手順で更新します。サービスのイメージはリリースのリンクを開き、ダイジェストが[インストーラー](install.md#再実行と更新)に反映されたことを確認してから再実行してください。[ゲームイメージの交換](operate.md#ゲームイメージの交換)は別に行います。

## ログイン

管理 API の HTTPS アドレスと、サーバーの管理者から受け取ったトークンファイルが必要です。プライベート証明書を使っている場合は、CA 証明書も受け取ってください。ゲームの管理に Kubernetes の権限は必要ありません。

```sh
chmod 600 /secure/operator
astroctl auth login --url https://astro.example.test --token-file /secure/operator --ca /secure/ingress-ca.crt
astroctl auth status
astroctl list
```

- アドレスは `https://ホスト名` と、必要な場合のポートだけを入力します。`/api` は付けません。
- ログイン情報に保存されるのは、アドレスとファイルのパスだけです。トークンの値をコマンドに直接書かないでください。
- インストールスクリプトが作ったトークンと証明書は `~/.astroneer/pki` にあります。管理 API はそのコンピューターの 443 番ポートで受け付けます。別のコンピューターから使うには、そのポートに接続でき、ホスト名がそのコンピューターを指している必要があります。0.13.0 からは、そのコンピューターのアドレスでも接続できます。[別のコンピューターから管理する](operate.md#別のコンピューターから管理する)を参照してください。
- `astroctl auth logout` は、このコンピューターのログイン情報だけを削除します。トークンは無効になりません。

| 権限 | できること |
| --- | --- |
| `view` | 状態、参加者、セーブ一覧の確認 |
| `operate` | 確認に加えて、起動、停止、ゲームのコマンド |
| `servers:create` | 新しいサーバーの登録。動的作成を有効にしたサイトだけで使えます。標準のインストールでは無効です。 |

## ゲームサーバーを 1 台追加する

`astroctl create --help` に `--context` が表示される場合、クラスターをインストールした Ubuntu の端末で実行します。`moon` は新しいサーバーの管理用 ID です。WSL では `astroneer` の代わりに `astro-wsl` を使います。

```sh
astroctl create moon --context astroneer
```

リレーの再起動で接続が一時的に切れることがあるため、プレイヤーがいないときに実行してください。追加して起動するのは新しいサーバーだけです。ゲームファイルを共有している場合は、追加前に[共有の手順](cluster.md)に従ってください。

1. **Playit** では、インストール済みのエージェントに接続した空き UDP トンネルのグローバル IPv4 アドレスと UDP ポートを入力します。エージェントがない場合は、先に [Playit の設定](install.md)を完了してください。空きトンネルがない場合は、Playit でそのエージェントにトンネルを追加してから同じコマンドを再実行してください。
2. **UPnP** は Ubuntu を直接インストールした単一ノードで使います。初期 IP 許可リストを確認し、ルーターのルール登録にも同意すると、登録して結果を確認します。
3. **手動ポート転送** も Ubuntu を直接インストールした単一ノードで使います。グローバル IPv4 アドレスと許可リストを確認し、表示された UDP ルールをルーターに追加してください。外部と内部のポート番号を同じにし、転送先には表示された LAN アドレスを指定します。

Steam の **表示 → ゲームサーバー → お気に入り** に表示されたアドレスとポートを追加し、LAN の外から接続を確認します。API で動的に登録する場合、上記の権限で `--context` を省き、`astroctl create moon --wait` を実行します。

## ゲームのコマンド

| やりたいこと | コマンド |
| --- | --- |
| サーバーの一覧、状態、参加者、セーブの一覧 | `astroctl list`、`status factory`、`players factory`、`saves factory` |
| 起動、停止、再起動 | `start factory`、`stop factory`、`restart factory` |
| セーブ、別の名前でセーブ | `save factory`、`save factory MyWorld` |
| 参加者を退出させる | `kick factory <プレイヤー ID>`。ID は `players` に表示されます。 |
| ホワイトリストの有効化と無効化 | `whitelist factory on`、`whitelist factory off` |
| 区分を変える | `category factory <名前> whitelisted`。半角英数字と記号の名前だけ使えます。管理者は [`admin`](operate.md#管理者の登録) で登録してください。 |
| 保存したワールドを読み込む | `world load factory MyWorld`。接続が切れることがあるので、先にセーブしてください。 |
| 新しいワールドを作る | `world create factory MyWorld`。バージョン 1.47.12.0 でゲームが終了したことがあるので、先に[バックアップ](operate.md#ワールドのバックアップと復元)してください。 |
| 進行中の処理を確認する | `operation factory <処理 ID>` |

- `--wait` は終わるまで待ちます。標準の上限は 600 秒で、`--timeout <秒>` で変えられます。起動には `--timeout 1500` をお勧めします。
- 応答を受け取れなかった場合は、先に `operation` で確認してください。同じ要求をもう一度送るときは、最初の `--key` をそのまま使うと二重の実行を防げます。
- `shutdown` はゲームのプロセスだけを終了し、すぐに再び起動します。サーバーを停止するには `stop` を使ってください。

自動化には `--json` と終了コードを使ってください。JSON のフィールド名と状態の値は、どの言語でも同じです。`findings` や `error` などの説明文は言語によって変わるので、文の内容で判断しないでください。

## クラスターの確認と管理

次のコマンドには `kubectl` と kubeconfig が必要です。インストールスクリプトが作るコンテキストは、WSL では `astro-wsl`、WSL を使わない Ubuntu では `astroneer` です。

| やりたいこと | コマンド |
| --- | --- |
| 構造の説明を見る。クラスターには接続しません。 | `astroctl cluster explain` |
| 全体の状態 | `astroctl cluster status --context $ctx` |
| ネームスペースとポート | `astroctl cluster namespaces --context $ctx`、`astroctl cluster ports --context $ctx` |
| 問題の点検 | `astroctl doctor --context $ctx`、`astroctl cluster verify --context $ctx` |
| [ラグの診断](operate.md#ラグの診断) | `astroctl doctor --context $ctx --performance factory` |
| [バックアップと復元](operate.md#ワールドのバックアップと復元)、[管理者の登録](operate.md#管理者の登録) | `astroctl backup`、`astroctl restore`、`astroctl admin` |
| [ゲームイメージの交換](operate.md#ゲームイメージの交換) | `astroctl cluster upgrade` |
| Playit エージェントのキーの有無 | `astroctl playit status --context $ctx` |

確認のコマンドは Secret の内容を表示しません。サーバーや設定を変更するコマンドは先に計画を表示し、`--apply` を付けたときだけ実行します。`astroctl backup` はすぐに実行され、ゲームをセーブして一時的な Pod を使います。

| ネームスペース | 用途 |
| --- | --- |
| `astro-servers` | サーバーごとに、ゲームと状態確認プログラムが一緒に動く Pod とワールドの保存先 |
| `astro-router` | 管理 API、起動と停止を担当するコントローラー、UDP リレー、Playit を使う場合のエージェント |
| `kube-system` | K3s が使う DNS、Traefik、ストレージ |

ゲームの UDP は Playit エージェント、リレー、ゲームの順に届きます。Playit を使わない場合は、コンピューターのポートからリレーに直接届きます。管理の要求は TCP 443 番ポートの HTTPS だけで受け付けます。ゲームの管理ポート (RCON) は外部に公開しません。

## サーバーを 1 台削除する

**すべてのサーバーが空になる時間にメンテナンスを計画します。** バックアップと削除の間は、全サーバーの管理 API、コントローラー、UDP リレーが停止します。新しい接続を控えてもらい、インストーラーの実行、自動配備、ほかの変更を中断してください。失敗すると管理者が復旧するまで停止が続く場合があります。

Kubernetes の管理者権限で対象のインストール先を使い、クラスター外に非公開のバックアップフォルダーを用意します。起動中のゲームが 1 つでもあれば、同じクラスターの API にログインしてください。CLI が証明書を確認します。参加者がいる場合、人数が不明な場合、ほかの操作が進行中の場合は削除を拒否します。

- インストーラーで作ったサーバーには標準構成と、それに一致する `setup/servers.env` が必要です。
- API で作ったサーバーは登録が完了し、削除に対応するコントローラー（astro-router v0.2.2）が使用可能である必要があります。イメージはダイジェストで固定し、管理者が各コントローラー Pod で機能確認コマンドを実行できるようにします。
- ワールドには 1 台のノードに固定された、回収ポリシーが `Delete` の K3s `local-path` ボリュームが必要です。Longhorn、OpenEBS、回収ポリシーが `Retain` のボリュームには対応していません。

**まず計画を表示します。** `factory` を正確なサーバー ID に、`astroneer` を対象のコンテキストに置き換えます。WSL では `astro-wsl` を使います。

```sh
astroctl delete factory --context astroneer --preview
```

端末で `--preview` を省略すると、計画を確認して全サーバーの一時中断に同意し、正確なサーバー ID を入力できます。Enter だけを押すか別の ID を入力すると削除を中止します。承認後にサーバーとストレージを再確認します。自動化では次のように `--confirm` の後に同じ ID を入力してください。

```sh
astroctl delete factory --context astroneer --maintenance --apply --confirm factory
```

ゲームを停止し、バックアップを元のワールドと照合して、セーブファイルと SHA-256 を検証します。その後サーバーを削除し、PVC とボリュームが両方とも消えたことを確認します。表示されたバックアップにはパスワードが含まれるので、非公開で保管してください。既定の保存先は `~/.astroneer/backup` です。`astroctl cluster status --context astroneer` で残りのサーバーを確認します。

ID とポートは予約されたままです。Playit のトンネルはアカウントに、ポート転送はルーターに残ります。インストーラーで作ったサーバーを削除した後は `setup/servers.env` で新しい番号を確認し、次回の実行前に `.env` の `SERVER_COUNT` と各設定の番号を合わせてください。最後のサーバーを削除すると、新しいサーバーを設置するまでリレーが停止します。

**中断した場合**はバックアップを保管し、クラスターの状態を確認してください。バックアップに失敗するとゲームが停止したままになる場合があります。`astro-router` に `astroctl-deletion` ロックが残っている場合は、管理者がバックアップのダイジェストと記録されたリソースをクラスターの実際の状態と照合してから復旧します。再試行のためにロックやファイナライザーを削除しないでください。

## 自分で用意した K3s に配置する

すでに運用している K3s に配置する場合や構成を変える場合は、開発文書を読んでください。英語と韓国語だけで提供しています。

- [K3s 配置テンプレート](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md): `astroctl cluster install` が準備するファイル、証明書、ストレージ
- [開発文書の一覧](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/README.md)
