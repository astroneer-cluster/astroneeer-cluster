# トラブルシューティング

[English](../en/troubleshooting.md) · [한국어](../ko/troubleshooting.md) · 日本語

例の `factory` はサーバーの管理用 ID に、`$ctx` はコンテキストに置き換えます。コンテキストは WSL では `astro-wsl`、WSL を使わない Ubuntu では `astroneer` です。

## インストール中

| メッセージまたは症状 | 対処 |
| --- | --- |
| `K3s が使うポートを、別のプログラムまたは WSL ディストリビューションが使用しています` | 表示されたポートを使うプログラムを終了します。別の WSL ディストリビューションの K3s は、そのディストリビューションで `sudo k3s-killall.sh` を実行して止めます。 |
| `エージェントに UDP トンネルがありません` | 入力したキーのエージェントにトンネルが接続されていることを確認します。 |
| `... の Local port (...) を公開ポート (...) と同じ値に変更してください` | Playit トンネルの Local port を直します。 |
| `番号の異なる UDP ポートが 1 つずつ、合計 ... 個必要ですが` | UDP トンネルの Port count を増やすか、トンネルを追加します。サーバーを 1 台だけインストールするのに設定ファイルに `SERVER_2_` や `SECOND_` の値がある場合は、`SERVER_COUNT=1` を入れます。 |
| `削除または停止した WSL ディストリビューションの K3s ネットワークが残っています`、`HTTPS の準備が時間内に完了しませんでした` | PowerShell で `wsl.exe --shutdown` を実行してから、インストールスクリプトをもう一度実行します。実行中のディストリビューションはすべて停止します。 |
| `インストール済みのサーバー ... が入力にありません` | インストール済みのすべてのサーバーの台数と管理用 ID を入力します。 |
| `このクラスターにはノード 2 が接続されています` | `NODE2_DISTRO` と `PLAYIT_KEY_2` を入力します。 |
| `実行中の ... サーバーのアドレスが` トンネルまたは新しいアドレスと異なります | `astroctl stop <ID> --wait` で停止してから、もう一度実行します。 |
| `2 つのディストリビューションのホスト名が同じです` | [手順 1](install.md#wsl) の `hostname` に別の名前を指定します。 |
| `... を起動できませんでした` | 最初のダウンロードには 15 分以上かかることがあり、ダウンロードは続いています。数分後にインストールスクリプトをもう一度実行してください。残りのサーバーを起動し、自動起動も登録します。 |

## 外部からの応答がないとき

インストールの結果に `外部からの応答なし` と表示された場合や、Steam にサーバーが表示されない場合は、順に確認します。Playit を使わない場合は 2 と 3 を飛ばし、ルーターがサーバーの UDP ポートをこのコンピューターに転送していることと、`PublicIP` が現在のグローバルアドレスであることを確認してください。

1. `astroctl --json status factory` を実行します。停止中や起動中は `HTTP 503` が返ることがあります。自分で停止したサーバーを再開するには、`astroctl start factory --wait --timeout 1500` を実行します。`local.state` が `ready` になってから Steam で再度接続してください。
2. Playit のファイアウォールが、参加する PC のグローバル IP を許可していることを確認します。グローバル IP は、その PC で `curl -4 https://api.ipify.org` を実行すると分かります。最も多い原因です。インストールスクリプトの確認には、サーバーのコンピューターのグローバル IP も必要です。
3. Playit エージェントのログを見ます。

   ```sh
   kubectl --context $ctx -n astro-router logs deploy/playit-agent --tail=20
   ```

   | ログ | 意味 |
   | --- | --- |
   | `playit connected` | エージェントは正常です。ファイアウォールとトンネルの設定を確認してください。 |
   | `tunnel_count=0` | 入力したキーとは別のエージェントにトンネルを作っています。 |
   | IPv6 の `Network unreachable`、起動直後の `SessionNotSetup` | `playit connected` も表示されていれば無視できます。 |

   エージェントが `ContainerCreating` のまま進まない場合は、キーが登録されていません。インストールスクリプトをもう一度実行してください。
4. PC のファイアウォールや VPN が UDP を止めていないことを確認します。
5. サーバーとゲームのバージョンが同じことを確認します。サーバーのバージョンは `astroctl --json status factory` の `build` に表示されます。

## サーバーが止まる、起動しないとき

| 症状 | 対処 |
| --- | --- |
| WSL のウィンドウを閉じるとサーバーが止まる | [WSL を動かし続ける](operate.md#wsl-を動かし続ける)に従います。 |
| `wsl.exe --shutdown` の後、サーバーが止まっている | PowerShell で `Get-ScheduledTask -TaskName 'Astroneer WSL *' \| Start-ScheduledTask` を実行します。ゲームが起動するまで数分かかります。 |
| 起動時に `startup_timeout` | ゲームのファイルのダウンロードに 15 分以上かかっています。ダウンロードは続いています。数分後に `astroctl start factory --wait --timeout 1500` をもう一度実行してください。 |
| ゲームイメージを変えた後に起動しない | astroctl 0.9.0 以前で変えていないか確認します。更新してから[交換の手順](operate.md#ゲームイメージの交換)をやり直します。 |
| Pod が `Error` で、`stage-stop` のログに `cp: cannot create regular file '/hook/deno'` | astroctl 0.2.0 以前の配置ファイルで自分で作ったクラスターで起こります。[直し方](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/guides/wsl-single-node.ko.md#wsl-재시작-후-게임-pod가-error일-때) (韓国語) に従います。ワールドは残ります。 |

ゲームのログは次のコマンドで見られます。

```sh
kubectl --context $ctx -n astro-servers logs factory-0 -c game --tail=50
```

## astroctl のエラー

| エラー | 意味と対処 |
| --- | --- |
| `Unable to read /etc/rancher/k3s/k3s.yaml`、`コンテキストと権限を確認してください` | `kubectl` が設定を見つけられませんでした。新しいターミナルを開くか、`export KUBECONFIG=$HOME/.kube/config` を実行します。それでも出る場合は、`astroctl list` でサーバー ID を確認します。 |
| `HTTP 401` | トークンが間違っているか、交換されています。トークンファイルを確認して、ログインし直します。 |
| `HTTP 403` | このサーバーに対する権限がありません。 |
| `HTTP 404` | サーバー ID または処理 ID が間違っています。 |
| `HTTP 409` | 別の処理が進行中か、サーバーの準備ができていません。少し待ってからやり直します。 |
| `HTTP 503` | サーバーが停止中または起動中です。停止中のサーバーの `status` は、必ずこのエラーになります。 |
| 証明書または HTTPS 接続のエラー | アドレス、`--ca` のファイル、コンピューターの時計を確認します。証明書の期限は `openssl x509 -enddate -noout -in ~/.astroneer/pki/ingress.crt` で確認できます。期限が切れている場合は、インストールコマンドをもう一度実行してください。astroctl 0.11.0 以降が証明書を更新します。別のコンピューターで `ingress-ca.crt` のコピーを使っている場合は、その後でもう一度コピーしてください。 |

解決しない場合は、[Issue](https://github.com/astroneer-cluster/astroneeer-cluster/issues) に astroctl のバージョン、実行したコマンド、エラーメッセージを書いてください。キー、パスワード、トークンは消してから投稿してください。
