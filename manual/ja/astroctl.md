# astroctl コマンド

[English](../en/astroctl.md) · [한국어](../ko/astroctl.md) · 日本語

`astroctl` はゲームサーバーを管理するコマンドです。インストールスクリプトでサーバーを作った場合は、すでにインストールとログインが済んでいます。このページでは、別のコンピューターで使う方法とすべてのコマンドを説明します。普段の使い方は[運用](operate.md)にあります。

## CLI だけをインストールする

Node.js 22.14 以降が必要です。

```sh
npm install -g @mirolab/astroctl
astroctl --version
astroctl init
```

`init` は設定フォルダーを作り、[コーディングアシスタント用のファイル](operate.md#コーディングアシスタントで管理する)を準備します。フォルダーは `--home`、`ASTRONEER_HOME`、`~/.astroneer` の順に決まります。更新するときも同じコマンドを実行してください。インストールスクリプトで作った環境では `sudo env PATH="$PATH" npm install -g @mirolab/astroctl@latest && astroctl init` を使います。

ヘルプと結果は、システムの言語に合わせて英語、韓国語、日本語で表示され、それ以外の言語では英語になります。WSL では通常英語になります。言語を固定するには `~/.bashrc` に追加してください。

```sh
export ASTROCTL_LANG=ja      # en, ko, ja
```

## 更新の確認

`astroctl updates` は npm で CLI の最新バージョンを確認します。コンテキストを指定すると、配備したイメージを確認済みの一覧と比較します。コントローラーとリレーを別々に確認し、停止中のサーバーもゲームとチェッカーの両方を確認します。

```sh
astroctl updates
astroctl updates --context astroneer
astroctl --json updates --context astroneer
```

WSL でインストールした場合は `astro-wsl` を使います。不明なイメージは個別に確認してください。更新前にリリース情報とインストールスクリプトが指定するバージョンを確認してください。端末で `astroctl cluster status` を実行しても更新の案内が表示されます。公開されたリリース情報は最長 6 時間保存します。確認だけではインストール内容は変わりません。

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
- インストールスクリプトが作ったトークンと証明書は `~/.astroneer/pki` にあります。管理 API はそのコンピューターの 443 番ポートで受け付けます。別のコンピューターから使うには、そのポートに接続でき、ホスト名がそのコンピューターを指している必要があります。
- `astroctl auth logout` は、このコンピューターのログイン情報だけを削除します。トークンは無効になりません。

| 権限 | できること |
| --- | --- |
| `view` | 状態、参加者、セーブ一覧の確認 |
| `operate` | 確認に加えて、起動、停止、ゲームのコマンド |
| `servers:create` | 新しいサーバーの登録。動的作成を有効にしたサイトだけで使えます。標準のインストールでは無効です。 |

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
| `astro-router` | 管理 API、起動と停止を担当するコントローラー、UDP リレー、Playit エージェント |
| `kube-system` | K3s が使う DNS、Traefik、ストレージ |

ゲームの UDP は Playit エージェント、リレー、ゲームの順に届きます。管理の要求は TCP 443 番ポートの HTTPS だけで受け付けます。ゲームの管理ポート (RCON) は外部に公開しません。

## サーバーを 1 台削除する

最初に削除計画を表示して、サーバー ID、クラスター、ストレージ、影響を受けるサービスを確認してください。すべてのサーバーに接続中のプレイヤーがいない時間に実行します。バックアップと削除の間はサイト全体の管理 API と UDP リレーが停止します。処理に失敗した場合は管理者が復旧するまで停止が続くことがあります。

標準のインストーラーで作ったサーバーか、削除に対応したコントローラーで作成が完了した API サーバーに使います。回収ポリシーが `Delete` の K3s `local-path` ストレージだけをサポートします。最後の静的サーバーを削除すると、新しいサーバーを設置するまでリレーは停止したままです。

```sh
astroctl delete factory --context astroneer
astroctl delete factory --context astroneer --maintenance --apply --confirm factory
```

対象のゲームを停止し、クラスター外に保存したバックアップを検証した後でサーバーとワールドを削除します。バックアップは残ります。削除したサーバーのポートを別のサーバーへ自動的に割り当てることはありません。メンテナンス用のロックを記録した後に削除が中断した場合は、バックアップを保管し、表示された状態を確認してから作業を再開してください。

## 自分で用意した K3s に配置する

すでに運用している K3s に配置する場合や構成を変える場合は、開発文書を読んでください。英語と韓国語だけで提供しています。

- [K3s 配置テンプレート](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md): `astroctl cluster install` が準備するファイル、証明書、ストレージ
- [開発文書の一覧](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/README.md)
