# サーバー設定

[English](../en/settings.md) · [한국어](../ko/settings.md) · 日本語

ゲーム設定は、ゲームの **Server Admin** メニューで変えるのがいちばん簡単です。メニューにない項目は、サーバーを停止して設定ファイルを編集します。初期値は dedicated server 1.47.12.0 で確認した値です。

## 設定ファイルの編集

参加者が全員退出した後、サーバーが動いているコンピューターで行ってください。`factory` はサーバーの管理用 ID に置き換えます。

```sh
astroctl stop factory --wait
file=$(sudo find ~/.astroneer/storage /var/lib/rancher/k3s/storage \
  -path '*_saved-factory-0/world/Config/WindowsServer/AstroServerSettings.ini' 2>/dev/null)
echo "$file"             # パスが 1 つだけ表示されること
sudo nano "$file"
astroctl start factory --wait --timeout 1500
```

- サーバーの実行中に編集すると、ゲームが終了するときに上書きされることがあります。
- 編集する項目は、すべて `[/Script/Astro.AstroServerSettings]` セクションにあります。
- このファイルには参加パスワードと管理用パスワードが含まれるので、共有しないでください。

## 参加と権限

| 項目 | 初期値 | 説明 |
| --- | --- | --- |
| `ServerName` | インストール時に入力した名前 | サーバー一覧に表示される名前 |
| `ServerPassword` | 空 | 参加パスワード。空の場合はパスワードなしで参加できます。 |
| `MaximumPlayerCount` | `8` | 最大人数。8 人まで指定できます。 |
| `OwnerName` | 空 | 所有者にする人の Steam 表示名 |
| `OwnerGuid` | 空 | 所有者の内部 ID。所有者を新しく決めるには、`OwnerName` を入力し、この値を `0` にして、その人が最初に参加します。登録された後は、サーバーが書き込んだ値を維持してください。 |
| `DenyUnlistedPlayers` | `False` | `True` にすると、登録した人だけが参加できます。有効にする前に、所有者と招待した人が登録されていることを確認してください。 |
| `PlayerProperties` | 空 | 人ごとの ID、名前、区分。直接編集せず、**Server Admin** メニューか [`astroctl admin`](operate.md#管理者の登録) を使ってください。 |
| `PlayerActivityTimeout` | `0` | 操作のない人を切断するまでの秒数。`0` は切断しません。 |

## ワールドとセーブ

| 項目 | 初期値 | 説明 |
| --- | --- | --- |
| `ActiveSaveFileDescriptiveName` | `SAVE_1` | 読み込むセーブの名前。ファイルが `MyBase$2026.12.19-20.00.00.savegame` なら `MyBase` を入力します。 |
| `bLoadAutoSave` | `True` | 起動時に自動セーブを読み込みます。 |
| `AutoSaveGameInterval` | `900` | 自動セーブの間隔 (秒) |
| `BackupSaveGamesInterval` | `7200` | ゲームがセーブファイルのコピーを作る間隔 (秒)。[`astroctl backup`](operate.md#ワールドのバックアップと復元) とは別のものです。 |

490KB のワールドで、自動セーブのときにサーバーの送信が約 0.16 秒止まったことがあります。間隔を長くすると止まる回数は減りますが、サーバーが異常終了したときに失う進行が増えます。

## 性能と終了

| 項目 | 初期値 | 説明 |
| --- | --- | --- |
| `MaxServerFramerate` | `30.000000` | 参加者がいるときの最大 FPS。上げると CPU を多く使います。 |
| `MaxServerIdleFramerate` | `3.000000` | 参加者がいないときの最大 FPS |
| `bWaitForPlayersBeforeShutdown`、`bDisableServerTravel` | `False` | 公式の説明がありません。初期値のままにしてください。 |

## 変えてはいけない項目

次の項目はインストールスクリプトまたはゲームが管理します。変えると、参加や `astroctl` が動かなくなることがあります。

| 項目 | 理由 |
| --- | --- |
| `PublicIP`、`Engine.ini` の `Port` | プレイヤーが接続するアドレスとポートです。Playit トンネルまたはこのコンピューターのアドレスです。起動するたびに書き直されます。 |
| `ConsolePort`、`ConsolePassword` | 管理サービスがゲームにコマンドを送るときに使います。 |
| `ServerGuid` | サーバーの固有 ID です。 |
| `ServerAdvertisedName`、`HeartbeatInterval`、`VerbosePlayerProperties` | サーバーの登録と管理に使う値です。 |

参考資料: [System Era 専用サーバー案内](https://astroneer.space/dedicatedserver/)、[AstroTuxLauncher の初期値](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138)
