# 運用

[English](../en/operate.md) · [한국어](../ko/operate.md) · 日本語

[インストール](install.md)が終わったサーバーを管理する方法です。新しいターミナルを開いて実行してください。例の `factory` は、インストール時に決めた管理用 ID に置き換えます。

`--context` が必要なコマンドにはクラスターの名前を指定します。インストールスクリプトが作る名前は次のとおりです。

```sh
export ASTROCTL_LANG=ja
ctx=astro-wsl      # WSL を使わない Ubuntu では astroneer
```

## 基本コマンド

```sh
astroctl list                                     # サーバーの一覧
astroctl status factory                           # 状態
astroctl players factory                          # 参加者
astroctl save factory --wait                      # セーブ
astroctl stop factory --wait                      # 停止
astroctl start factory --wait --timeout 1500      # 起動
```

最後のプレイヤーが退出しても、サーバーは動き続けます。停止中のサーバーは接続を試みても起動しません。起動や停止には、`operate` 権限のあるアカウントで[ログイン](astroctl.md#ログイン)し、上のコマンドを使います。`always_on` でも、`stop` で停止したサーバーが自動復旧で再起動することはありません。

- 停止する前に、参加者がいないことを確認してください。停止するときにワールドをもう一度保存します。
- 初期設定では、停止後に起動すると新しい Pod がゲームファイルを再度ダウンロードします。[ワールドは専用ボリュームに残ります](cluster.md#ストレージを選ぶ)。ビルドごとに 1 回だけダウンロードしてローカル SSD から読む場合は、[ゲームファイルを共有する](cluster.md#ゲームファイルを共有する)を参照してください。
- `average_fps` は参加者がいるとき約 30、いないとき約 3 です。参加者がいないときの低い値は故障ではありません。
- `save` が `unknown · save_could_be_automatic` と終了コード 1 を返すことがあります。新しいセーブはできていますが、自動セーブと区別できないという意味です。`astroctl --json saves factory` の `date` がコマンドの実行時刻より後であることを確認してください。この時刻は UTC です。

参加者の退出、ホワイトリスト、ワールドの切り替えは [astroctl コマンド](astroctl.md#ゲームのコマンド)にあります。 サーバーとワールドを削除する場合は[サーバーを 1 台削除する](astroctl.md#サーバーを-1-台削除する)の手順で先に計画を確認します。

## 更新の確認

```sh
astroctl updates --context "$ctx"
```

[確認結果](astroctl.md#更新の確認)を読み、サービスを更新する場合はメンテナンス中に[インストーラーを再実行](install.md#再実行と更新)します。このリリースのインストーラーはコントローラーとリレーの両方に [astro-router v0.4.0](https://github.com/astroneer-cluster/astro-router/releases/tag/v0.4.0) を、ゲームの状態確認に [astro-checker v0.3.0](https://github.com/astroneer-cluster/astro-checker/releases/tag/v0.3.0) を使います。更新後に同じコマンドでバージョンを確認してください。

`ghcr.io/astroneer-cluster/astro-router@sha256:5b6372dbcb90da483dff7321945bca293700348ff89adfe917960982cc94055c`

`ghcr.io/astroneer-cluster/astro-checker@sha256:67ccfe3903904d111a91596b3a4dab2668f088aa2c66a649cc8c9a3afb9c67ff`

## ワールドのバックアップと復元

```sh
astroctl backup factory --context $ctx
ls ~/.astroneer/backup
astroctl restore factory --context $ctx --file ~/.astroneer/backup/<ファイル名>            # 復元する内容の確認
astroctl restore factory --context $ctx --file ~/.astroneer/backup/<ファイル名> --apply    # 復元
```

`backup` はワールドを `factory-20261225-150405.tar.gz` のような 1 つのファイルに保存します。ゲームは止まらず、参加者がいても実行できます。実行中のサーバーは先にセーブし、セーブを確認できない場合はバックアップを作りません。最後のセーブをそのままバックアップするには `--no-save`、別の場所に保存するには `--file` を指定します。

> バックアップにはサーバーのパスワードが含まれるので、共有しないでください。PC の故障に備えて、別のコンピューターにもコピーしてください。

`backup`、`restore`、`admin` の実行中に Ctrl+C を押したら、後処理が終わるまで待ってください。もう一度 Ctrl+C を押すとすぐに終了します。補助 Pod が残っても 1 時間以内に停止します。同じワールドでやり直すときは、この Pod が停止するまで待ってください。

`restore` は `--apply` がないと、バックアップに入っているセーブの一覧と手順だけを表示します。`--apply` を付けると次の順に復元します。

1. 参加者がいる場合、または参加者を確認できない場合は停止します。ゲームが応答しないときは、先に `astroctl stop factory --wait` で停止してください。
2. 実行中のサーバーを停止します。
3. 今のワールドを `factory-before-restore-<日付>-<時刻>.tar.gz` にバックアップします。
4. セーブデータをバックアップのものに置き換えます。サーバー名やパスワードなどの設定は今の値のままです。
5. 実行中だったサーバーを起動し直し、復元したセーブが有効になっていることを確認します。停止中だったサーバーは停止したままにします。

置き換える前に失敗した場合や Ctrl+C を押した場合、ワールドは変わりません。エラーメッセージには、ワールドが変わったかどうかとサーバーの今の状態が表示されます。間違えて復元した場合は、3 で作ったファイルから復元し直してください。

astroctl 0.11.0 以降には `--with-settings` オプションがあります。サーバー名、パスワード、管理者などのサーバー設定もバックアップのものに置き換えます。インストールし直した後に戻すときや、[ワールドを移す](cluster.md#ワールドを移す)ときに使ってください。

削除スクリプトが作った `worlds-*.tar.gz` も使えます。別のサーバーのワールドを使うには、`--from` にバックアップ内のサーバー ID を指定します。

## 管理者の登録

Steam プロフィールの URL または 17 桁の番号で、ゲームの管理者を登録します。表示名はほかの人と重なることがあるため使えません。

```sh
astroctl admin factory https://steamcommunity.com/profiles/<番号> --context $ctx            # 手順の確認
astroctl admin factory https://steamcommunity.com/profiles/<番号> --context $ctx --apply    # 登録
```

サーバーを停止して起動し直すので、数分間参加できません。参加者がいる場合は実行しません。登録した人が参加した後、ゲームのメニューに **Server Admin** が表示されることを確認してください。コマンドが成功したのにメニューが表示されない場合は、[Issue](https://github.com/astroneer-cluster/astroneeer-cluster/issues) でお知らせください。

解除するには `--remove --apply` を追加します。ホワイトリストが有効なサーバーでは、解除された人は参加もできなくなります。所有者とブロックされた人は変更しません。

## ゲーム設定の変更

インストールスクリプトがゲーム設定を書き込むのは、新しいワールドを作るときだけです。その後は、ゲームの **Server Admin** メニューか設定ファイルで変更します。方法と項目は[サーバー設定](settings.md)にあります。

## ゲームイメージの交換

astroctl 0.19.0 のインストーラーで新しく作成する静的サーバーには、Wine 11.23 を含む `ghcr.io/astroneer-cluster/astroneer-game-server` v0.1.2 を使います。再実行時には既存の各サーバーのイメージを維持します。API で作成したサーバーのイメージ選択も変わりません。0.9.0 以前のスクリプトで作ったサーバーは以前のイメージ (`ghcr.io/birdhimself/astroneer-server`) を使い続け、インストールスクリプトを再実行すると交換のコマンドが表示されます。ワールドと設定はイメージの外にあるので、交換しても残ります。

ゲームファイルを共有するサーバーでは v0.1.0 を維持し、以下のイメージ交換手順をスキップしてください。Steam ビルドの変更や切り戻しには[ゲームファイルを共有する](cluster.md#ゲームファイルを共有する)のバージョン選択を使います。

**astroctl 0.10.0 以降が必要です。** 先に `astroctl --version` で確認してください。以前のバージョンはイメージだけを変えて起動コマンドを直さないので、ゲームが起動しません。

```sh
astroctl players factory
astroctl backup factory --context $ctx
astroctl stop factory --wait
astroctl cluster upgrade factory --context $ctx --image ghcr.io/astroneer-cluster/astroneer-game-server@sha256:6fd7a28809de322fe7af9282c64e62dd8d39cd1ffafff64c179aa6d5c8324fce
```

最後のコマンドはプレビューです。次の順に進めます。

1. `previous` に表示されたイメージを書き留めます。元に戻すときに必要です。
2. 同じコマンドに `--apply` を付けて実行します。
3. `astroctl start factory --wait --timeout 1500` で起動します。

ゲームのファイルをダウンロードし直すので、回線によっては 20 分以上かかります。15 分が過ぎて `startup_timeout` が表示されても、ダウンロードは続きます。ゲームが起動した後に、起動コマンドをもう一度実行してください。

元に戻すには、サーバーを停止し、`--image` に書き留めた以前のイメージを指定して同じように実行します。0.9.0 以前のインストールスクリプトをまた使う場合は、先に以前のイメージに戻してください。

## ラグの診断

ゲームが動いているコンピューターで実行します。約 10 秒間、状態を読むだけで、何も変更しません。

```sh
astroctl doctor --context $ctx --performance factory --profile-fps
```

| 項目 | 警告する場合 |
| --- | --- |
| サーバーティック | 参加者がいるときの FPS が 25 未満、最も忙しいゲームスレッドが 80% 以上、CPU の制限やメモリー不足による終了が発生、リソース要求量がない |
| サーバー内部経路 | ゲーム、リレー、Playit エージェントで UDP エラーが増加 |
| 外部遅延 | ping の応答が欠ける、ゲートウェイまで 20ms 超、1.1.1.1 まで 100ms 超 |
| ホスト温度 | 熱で CPU が遅くなる、または温度が上限の 90% に達する |

- 標準のインストールにはリソース要求量がないので、参加者がいなくてもサーバーティックは `警告` になります。ラグを調べるときは `thread_percent`、`throttled`、`oom_kill` を見てください。要求量は[下の手順](#ゲームのリソース要求量)で設定できます。
- `--tunnel <IPv4>` を追加すると、Playit トンネルのアドレスまでの遅延も測定します。ping と実際のゲームの UDP は経路が異なることがあります。
- ログイン、権限、センサーがないと、一部の項目が `一部のみ測定` や `測定不可` になります。
- 終了コードが 1 になるのは、何も測定できなかったときだけです。

`astroctl --json status factory` の `fps_history` には、参加者がいた直近 1 時間の最低 FPS と平均があります。`last_saved_at` はセーブログを別に接続したときだけ表示され、標準のインストールでは空です。

## ゲームのリソース要求量

メモリーや CPU が足りないときにゲームを優先するよう、要求量を設定できます。サーバーを停止してから実行してください。`--image` には今使っているイメージを指定します。

```sh
astroctl cluster upgrade factory --context $ctx --image <今のイメージ@sha256:...> --game-cpu 500m --game-memory 1Gi
```

プレビューを確認して `--apply` を付けます。このオプションは上限を追加しません。要求量がコンピューターの空き容量より大きいと、ゲームは起動しません。

## Playit のキーを変える

先に Playit で、トンネルを新しいキーのエージェントに割り当てます。公開アドレスが変わるサーバーは `astroctl stop <ID> --wait` で停止します。`~/.astroneer/.env` に `PLAYIT_KEY_1` がある場合は、そこに新しいキーを入力します。スクリプトはファイルのキーを使い、質問しません。その後、以前のキーを削除してスクリプトを再実行します。

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh &&
  kubectl --context $ctx -n astro-router delete secret playit-agent &&
  ASTROCTL_LANG=ja bash ubuntu-setup.sh &&
  kubectl --context $ctx -n astro-router rollout restart deploy/playit-agent
```

ノード 2 のキーを変えるときは、2 つの `kubectl` コマンドで `playit-agent-2` を使います。スクリプトが失敗した場合、実行中のエージェントが以前のキーを使えるのは再起動するまでです。スクリプトが成功するまで、WSL やコンピューターを再起動しないでください。

## 別のコンピューターから管理する

0.13.0 から、サーバーのコンピューターのアドレスでも管理 API に接続できます。証明書はそのアドレスで有効です。Playit を使わない場合は、グローバルアドレスでも有効です。

1. [CLI だけをインストールする](astroctl.md#cli-だけをインストールする)に従って、別のコンピューターに CLI だけをインストールします。
2. `~/.astroneer/pki` の `ingress-ca.crt` と `operator.token` を、`scp` などの安全な方法でコピーします。トークンがあれば誰でもサーバーを起動、停止できます。Linux と macOS では `chmod 600 operator.token` を実行します。
3. サーバーのコンピューターのアドレスでログインします。アドレスはインストールの最後に表示されます。

```sh
astroctl auth login --url https://192.168.0.10 --ca ingress-ca.crt --token-file operator.token
astroctl list
```

- アドレスが変わったら、インストールスクリプトをもう一度実行してください。証明書を更新します。
- 内部ネットワークから、サーバーのコンピューターの TCP 443 番ポートに接続できる必要があります。インターネットから使わない場合は、ルーターで転送しないでください。VPN のほうが安全です。
- WSL では、同じ PC の Windows からだけ `https://127.0.0.1` で接続できます。

## WSL を動かし続ける

WSL は開いているウィンドウがないとディストリビューションを停止し、ゲームサーバーも止まります。インストール時に自動起動に `yes` と答えると、ディストリビューションを動かし続けるタスクが Windows に登録されます。`no` と答えた場合は、インストールスクリプトを再実行して `yes` と答えてください。

このタスクは Windows にサインインしたときに始まります。`wsl.exe --shutdown` を実行した後は、PowerShell で自分で開始してください。

```powershell
Get-ScheduledTask -TaskName 'Astroneer WSL *' | Start-ScheduledTask
```

`wsl.exe --shutdown` はすべてのディストリビューションを停止します。実行する前に、参加者がいないことを確認し、ワールドをバックアップしてください。

## コーディングアシスタントで管理する

このページの作業はすべて Claude Code、Codex、Antigravity (`agy`) に任せられます。インストールスクリプトと `astroctl init` が `~/.astroneer` に案内とスキルを準備します。プログラムは、サーバーがあるコンピューターに別途インストールしてください。WSL では Windows ではなく Ubuntu の中にインストールします。

```sh
cd ~/.astroneer
claude        # または codex、agy
```

> サーバーの状態と参加者を教えて · ワールドをバックアップして · 参加できない原因を調べて

スキルの説明、サーバーや管理者を追加する例、インストールから削除まで任せる方法は[コーディングアシスタント](assistant.md)にあります。

| ファイル | 内容 |
| --- | --- |
| `AGENTS.md`、`CLAUDE.md` | アシスタントが守るルール。サーバーを停止したりワールドを変えたりする前に確認するよう案内します。 |
| `.agents/skills`、`.claude/skills` | `astroneer-monitor` は状態と更新を確認します。`astroneer-manage` はゲームの管理とサーバー 1 台の削除を行います。`astroneer-setup` はサーバーの追加、更新、全体の削除を、`astroneer-cluster` はノードとストレージを扱います。 |
| `.agents/askpass` | `sudo -A` にパスワードを渡すプログラム |

承認する前に、アシスタントが実行しようとしているコマンドを確認してください。astroctl を更新した後に `astroctl init` をもう一度実行すると、これらのファイルも新しくなります。自分で変更したファイルはそのまま残ります。`agy` 用のファイルは公式文書に合わせていますが、まだ実際には試していません。

サーバーの確認と管理には、通常 `sudo` は必要ありません。サーバーの追加や K3s の再起動のように `sudo` が必要な作業も任せる場合だけ、パスワードを `~/.astroneer/.env` に保存してください。次のコマンドは、パスワードを画面にもシェルの履歴にも残しません。

```sh
bash -c 'umask 077; f=~/.astroneer/.env; IFS= read -rsp "sudo password: " p; echo; [ -n "$p" ] || exit 1; touch "$f"; chmod 600 "$f"; sed -i --follow-symlinks "/^SUDO_PASSWORD=/d" "$f"; printf "\nSUDO_PASSWORD=%s\n" "$p" >> "$f"'
```

> パスワードはそのまま保存され、アシスタントが管理者権限でコマンドを実行できるようになります。不要になったら `sed -i '/^SUDO_PASSWORD=/d' ~/.astroneer/.env` で削除してください。
