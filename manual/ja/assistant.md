# コーディングアシスタント

[English](../en/assistant.md) · [한국어](../ko/assistant.md) · 日本語

Claude Code、Codex、Antigravity を使って、サーバーのインストール、管理、最後の削除まで行えます。やりたいことを伝えると、アシスタントが必要な情報をまとめて質問し、設定ファイルを準備します。キーとパスワードはそのファイルに自分で入力します。残りはアシスタントが行います。

[始め方](#始め方) · [依頼の例](#依頼の例) · [設定ファイル](#設定ファイル) · [アシスタントのルール](#アシスタントのルール) · [作業ごとに必要な情報](#作業ごとに必要な情報)

> 設定ファイル `~/.astroneer/.env` と `astroneer-setup`、`astroneer-cluster` のスキルには astroctl 0.11.0 以降が必要です。`astroctl --version` で確認してください。Antigravity 用のファイルは公式文書に合わせていますが、まだ実際には試していません。

## 始め方

サーバーがあるコンピューターに、プログラムを 1 つインストールします。WSL では Windows ではなく Ubuntu の中にインストールしてください。

| プログラム | インストール | 起動 | スキルの呼び出し |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs) | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude` | `/astroneer-setup` |
| [Codex](https://developers.openai.com/codex/cli) | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `codex` | `$astroneer-setup` |
| [Antigravity](https://antigravity.google/docs) | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `agy` | `/astroneer-setup` |

### サーバーをインストールする前

空のフォルダーでプログラムを起動し、次のように依頼します。

```text
https://raw.githubusercontent.com/astroneer-cluster/astroneeer-cluster/main/manual/ja/assistant.md
を読んで、このコンピューターに ASTRONEER サーバーをインストールして。必要な情報は最初にすべて質問して。
```

### サーバーをインストールした後

インストールスクリプトが、3 つのプログラム用の案内とスキルを `~/.astroneer` に準備します。このフォルダーでプログラムを起動してください。

```sh
cd ~/.astroneer
claude        # または codex、agy
```

| スキル | 内容 |
| --- | --- |
| `astroneer-monitor` | 状態、参加者、セーブの一覧、ログを表示し、ラグの原因を調べます。何も変更しません。 |
| `astroneer-manage` | サーバーの起動、停止、セーブ、ワールドのバックアップと復元、管理者とプレイヤーの管理 |
| `astroneer-setup` | サーバーの追加、更新、すべての削除 |
| `astroneer-cluster` | ノードの追加と削除、Longhorn と OpenEBS のインストール、ワールドを別のストレージに移す作業 |

スキルの名前を指定しなくてもかまいません。プログラムが依頼に合うスキルを選びます。astroctl を更新した後は、`astroctl init` がスキルを新しいバージョンに変えます。

## 依頼の例

| 依頼 | アシスタントの質問 | 行われること |
| --- | --- | --- |
| 「Moon Base という 4 人用のゲームサーバーを追加して」 | 管理用 ID、所有者、参加パスワードを使うか | 設定ファイルにサーバーを追加します。パスワードは利用者がファイルに入力し、その後インストールスクリプトを実行します。 |
| 「今みんな参加できる? ゲームがカクカクする」 | サーバーが複数ある場合は、どのサーバーか | 状態を読み、約 10 秒間測定します。 |
| 「この人を管理者にして: `https://steamcommunity.com/profiles/…`」 | どのサーバーか | 手順を表示し、承認後にサーバーを再起動します。 |
| 「友だちだけが参加できるようにして」 | サーバーとプレイヤー名 | プレイヤーをリストに入れ、ホワイトリストを有効にします。 |
| 「基地を壊す人を退出させて」 | 参加者のうち誰か | その人を退出させ、名前をブロックするか質問します。 |
| 「何かを変える前に、毎回ワールドをバックアップして」 | なし | バックアップし、ファイル名を伝えます。 |
| 「昨日のワールドに戻して」 | どのバックアップか | バックアップに入っているセーブの一覧を表示します。承認後、今のワールドをバックアップしてから置き換えます。 |
| 「2 台目のコンピューターをノードにして」 | アドレス、ユーザー名、そこで動かすサーバー。SSH キーでの接続は利用者が準備します。 | コンピューターを接続し、新しいワールドをそこに作ります。 |
| 「Longhorn を使って、ワールドを 2 台のコンピューターに置いて」 | コピーの数、移すワールド | Longhorn をインストールし、バックアップを使ってワールドを移します。 |
| 「ワールドだけ残して、すべて削除して」 | Node.js も削除するか | バックアップし、削除する項目を表示して、承認後に残りを削除します。 |

## 設定ファイル

`~/.astroneer/.env` には、インストールスクリプトに渡す答えが入ります。利用者が伝えた内容はアシスタントが書き、利用者が入力する場所は `<…>` で示します。

```ini
PLAYIT_KEY_1=<Playit エージェントのキー>
SUDO_PASSWORD=<sudo のパスワード>
SERVER_COUNT=1
SERVER_1_ID=factory
SERVER_1_NAME=My Factory
SERVER_1_PASSWORD=<参加パスワード。なければ空>
SERVER_1_MAX_PLAYERS=8
```

ターミナルでファイルを開き、印の部分を書き換えます。`Ctrl+O` と `Enter` で保存し、`Ctrl+X` で閉じたら、アシスタントに続けるよう伝えてください。

```sh
nano ~/.astroneer/.env
```

- キーとパスワードをチャットに書かないでください。アシスタントには、入力が終わったファイルを開かないよう案内しています。
- 値は等号のすぐ後に、引用符を付けずに書いてください。
- `SUDO_PASSWORD` を書いておくと、インストールスクリプトとアシスタントが `sudo` の必要な作業まで進めます。パスワードはそのまま保存され、管理者権限を与えることになるので、不要になったらこの行を削除してください。書かない場合、`sudo` が必要なコマンドはターミナルで自分で実行します。
- 後でサーバーを追加したり更新したりするときも Playit のキーが必要なので、ファイルは残しておいてください。
- 不明なキーがある場合や印が残っている場合、インストールスクリプトは停止します。ほかの内容は書かないでください。
- 削除スクリプトはこのファイルを残します。`rm ~/.astroneer/.env` で自分で削除してください。

## アシスタントのルール

ここからは、アシスタントが読む内容です。

1. **先に読む。** 下から該当する作業を探して読み、そこからリンクしているほかのページの該当部分も読みます。ほかのページはこのページと同じフォルダーにあります。たとえば `install.md` は `assistant.md` の隣にあります。覚えている内容よりも、このページのコマンドと値に従います。インストール済みのバージョンの `--help` は、このページよりも優先します。
2. **調べられることは自分で確認する。** 作業に書かれた確認コマンドを実行し、コマンドでわかることは質問しません。`--context` に使うコンテキストは `astroneer` で、WSL では `astro-wsl` です。コマンドごとに新しいシェルが開く場合は、`KUBECONFIG=~/.kube/config` とほかの変数を毎回設定し直します。
3. **残りはまとめて質問する。** 表のうち、まだわからない項目をすべて 1 つのメッセージに入れ、利用者の言語で質問し、項目ごとに初期値を伝えます。すでに聞いたことは質問しません。必須の答えがそろってから始めます。
4. **秘密の値をチャットに入れない。** キー、パスワード、トークンを質問しません。設定ファイルに `<…>` の印を書き、利用者に書き換えてもらいます。その後は、ファイルを開いたり、表示したり、コピーしたりしません。
5. **計画を見せる。** 何が変わり、どのサーバーが止まり、誰の接続が切れ、何が削除されるかを伝えて、承認を待ちます。作業とサーバーをはっきり指定した依頼は、その作業だけへの承認とみなします。ワールドの削除には、必ず別に承認をもらいます。
6. **最後まで実行する。** インストールとゲームの起動には 30 分ほどかかることがあるので、制限時間を長くするか、バックグラウンドで実行します。エラーが出たらメッセージを読み、原因を直してから同じコマンドをもう一度実行します。[トラブルシューティング](troubleshooting.md)を参照します。エラーを避けるためにワールド、PVC、Pod、ネームスペースを削除しません。
7. **確認して報告する。** 確認したこと、確認していないこと、Steam からの参加のように利用者だけが確認できることを分けて伝えます。

設定ファイルに使うコマンドです。

```sh
# ファイルを作ります。利用者だけが読めます。すでにあれば次のコマンドに進みます。
(umask 077; mkdir -p ~/.astroneer; [ -e ~/.astroneer/.env ] || cat > ~/.astroneer/.env <<'END'
PLAYIT_KEY_1=<Playit エージェントのキー>
SERVER_COUNT=1
END
)

# ほかの値を見ずに、値を 1 つ変えます。
sed -i -e '/^SERVER_COUNT=/d' -e '$a\' ~/.astroneer/.env; echo 'SERVER_COUNT=2' >> ~/.astroneer/.env

# 利用者がまだ入力していない値の名前だけを表示します。何も出なければ、すべて入力済みです。
sed -n 's/=<.*>$//p' ~/.astroneer/.env

# キーを見ずに形式だけを確認します。結果が 1 であることを確認します。
grep -cE '^PLAYIT_KEY_1=[0-9a-f]{64}$' ~/.astroneer/.env
```

アシスタントには、`sudo` がパスワードを質問できるターミナルがありません。`sudo -n true` が失敗する場合は、`sudo` の代わりに `SUDO_ASKPASS=~/.astroneer/.agents/askpass sudo -A` を使います。この小さなプログラムは、設定ファイルの `SUDO_PASSWORD` を読みます。パスワードを出力するので、直接実行しません。インストールスクリプトがこのプログラムを準備します。`ufw` の設定のようにインストール前に必要な場合は、先に取得します。

```sh
mkdir -p -m 700 ~/.astroneer/.agents
curl -fsSLo ~/.astroneer/.agents/askpass https://raw.githubusercontent.com/astroneer-cluster/astroneeer-cluster/main/cli/agent/askpass.sh
chmod 700 ~/.astroneer/.agents/askpass
```

インストールスクリプトを実行する前に、このコピーを `rm ~/.astroneer/.agents/askpass` で削除します。残しておくと利用者のファイルとみなされ、更新されません。

利用者が `sudo` のパスワードを保存したくない場合は、ほかの準備をすべて済ませてから、`sudo` が必要なコマンドやインストールスクリプトをターミナルで実行してもらいます。

## 作業ごとに必要な情報

**必須**は、答えがないと始められないという意味です。**秘密**は、利用者が設定ファイルに自分で入力するという意味です。

インストールスクリプトを実行するたびに、設定ファイルに次の値が必要です。サーバーを追加するとき、更新するとき、ワールドを移すときも同じです。何かを停止したり削除したりする前に確認します。

| 設定 | 必要な場合 | 確認方法 |
| --- | --- | --- |
| `PLAYIT_KEY_1` | 常に | 上のコマンドで 1 が表示されます。 |
| `SUDO_PASSWORD` | `sudo -n true` が失敗する場合。削除スクリプトにも必要です。 | `grep -c -e '^SUDO_PASSWORD=[^<]' -e '^SUDO_PASSWORD=<.*[^>]$' ~/.astroneer/.env` で 1 が表示されます。 |
 ~/.astroneer/.env` で 1 が表示されます。 |
| `NODE2_DISTRO`、`PLAYIT_KEY_2` | WSL にノード 2 がある場合 | `kubectl -n astro-router get deployment playit-agent-2` に表示されます。 |
| `API_HOST` | `astro.example.test` 以外の名前でインストールした場合 | `kubectl -n astro-router get ingress astro-api -o jsonpath='{.spec.rules[0].host}'` |

### インストール

文書: [インストール](install.md)

先に確認します。

```sh
. /etc/os-release; echo "$ID $VERSION_ID"; uname -m; ps -p 1 -o comm=; id -u; hostname
grep -i microsoft /proc/sys/kernel/osrelease      # 結果があれば WSL
ss -lnt | grep -E ':(80|443|6443|10250) '         # 何も出ないこと
grep -s '^ENABLED=yes' /etc/ufw/ufw.conf          # 結果があれば ufw が有効
nproc; free -h; df -h ~; ls -d ~/.astroneer ~/.kube 2>/dev/null
```

[対応環境](install.md#対応環境)にないコンピューターの場合、ポートが使われている場合、`~/.kube/config` にほかのクラスターがある場合は、停止して理由を説明します。`ufw` が有効な場合は、インストールの前に[説明のとおり](install.md#wsl-を使わない-ubuntu) Pod の通信を許可します。

| 設定 | 利用者への質問 | 使える値 | 初期値 |
| --- | --- | --- | --- |
| `PLAYIT_KEY_1` | Playit のエージェントと、サーバーの台数分の UDP ポートがありますか? なければ [Playit の設定](install.md#2-playit-の設定)を一緒に行います。 | 必須、秘密。0-9 と a-f の 64 桁 | |
| `SERVER_COUNT` | ゲームサーバーを何台インストールしますか? | 1~128 | `1` |
| `SERVER_1_ID` | コマンドで使う短い ID は何にしますか? 後から変更できません。 | 英小文字で始め、英小文字、数字、ハイフンで 15 文字まで。ハイフンは続けて使うことも、末尾に使うこともできません。`servers` と `game` は使えません | `factory`、`second`、`server-3` |
| `SERVER_1_NAME` | ゲームに表示する名前は何にしますか? | 半角英数字と記号 | `Astroneer <ID>` |
| `SERVER_1_PASSWORD` | 参加パスワードを使いますか? | 秘密。半角英数字と記号。空ならパスワードなし | なし |
| `SERVER_1_OWNER` | 所有者の Steam 表示名は何ですか? | 半角英数字と記号 | なし |
| `SERVER_1_MAX_PLAYERS` | 最大何人まで参加しますか? | 1~8 | `8` |
| `STORAGE_CLASS` | WSL ではほかのコンピューターを追加できないので、質問しません。コンピューターは 1 台で十分ですか? それともワールドを複数のコンピューターの間で移せるようにしますか? 複数なら、先に初期値でインストールします。その後、[ノードとストレージ](cluster.md#ストレージを選ぶ)に従ってノードとストレージを追加し、ワールドを移します。 | ストレージクラスの名前 | `local-path` |
| `AUTOSTART` | WSL の場合だけ: Windows へのサインイン時にサーバーを自動で起動しますか? | `yes` または `no` | `no`。`yes` をお勧めします。 |
| `NODE2_DISTRO`、`PLAYIT_KEY_2` | WSL でノード 2 台を希望する場合だけ: ノード 2 にするディストリビューションはどれですか? | `wsl.exe --list` に表示される名前。キーは秘密です。 | なし |
| `SUDO_PASSWORD` | `sudo` のパスワードをファイルに保存しますか? それともインストールスクリプトを自分で実行しますか? `sudo -n true` が成功すれば質問しません。 | 秘密 | |

ほかのサーバーは `SERVER_2_`、`SERVER_3_` のように番号で区別します。ID、名前、参加パスワードを使うかどうか、所有者、人数はサーバーごとに質問します。ホスト名 `API_HOST` を変えることはほとんどないので、質問せずに初期値を使います。

承認後に実行します。

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh
bash ubuntu-setup.sh --help | grep SUDO_PASSWORD      # 何も出なければ停止します。設定ファイルを読まないバージョンです
ASTROCTL_LANG=ja bash ubuntu-setup.sh --yes
```

インストールスクリプトは `~/.astroneer/.env` を自分で読みます。`--yes` はない値に初期値を使い、パスワードの初期値は**パスワードなし**です。実行する前に、利用者と設定を確認します。

確認: `astroctl list` と `astroctl status <ID>` で、すべてのサーバーが `ready` になっていることを見ます。インストールスクリプトの最後に、サーバーのアドレスと外部からの応答の有無が表示されます。利用者に Steam で使うアドレスを伝え、最後の確認として[参加](install.md#4-ゲームに参加する)してもらいます。`SUDO_PASSWORD` を次の作業のために残すかどうかも質問します。

### サーバーの追加

文書: [再実行と更新](install.md#再実行と更新)

先に確認します。`astroctl list` にサーバーが、`cat ~/.astroneer/setup/servers.env` に番号、ID、ポートが表示されます。

| 設定 | 利用者への質問 | 使える値 | 初期値 |
| --- | --- | --- | --- |
| `SERVER_COUNT` | 何台追加しますか? | 今のサーバーも含めた合計 | 1 台追加 |
| `SERVER_<番号>_ID`、`_NAME`、`_PASSWORD`、`_OWNER`、`_MAX_PLAYERS` | インストールのときと同じ質問を、新しいサーバーについてだけします。 | 上の表と同じ | 上の表と同じ |
| `SERVER_<番号>_NODE` | ノードが複数ある場合だけ: どのコンピューターで動かしますか? | `kubectl get nodes` に表示される名前 | 1 台目のノード |
| Playit のポート | Playit に、新しいサーバーごとに空いている UDP ポートがありますか? | 必須。なければ先にトンネルを追加します。 | |
| そのほかの値 | [実行のたびに必要な設定](#作業ごとに必要な情報)のうち、足りないものだけ | その表を参照 | |

今あるサーバーの番号と ID は変えません。ほかのものが一緒に更新されないように、インストール済みのバージョンと同じスクリプトを使います。

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/download/astroctl-v$(astroctl --version)/ubuntu-setup.sh
ASTROCTL_LANG=ja bash ubuntu-setup.sh --yes
```

すでにあるものは省略されます。接続が少しの間切れることがあるので、参加者がいる場合は先に質問します。停止しているサーバーも起動します。停止したままにするには `--no-start` を付け、新しいサーバーだけを `astroctl start <ID> --wait --timeout 1500` で起動します。

### 更新

文書: [再実行と更新](install.md#再実行と更新)

| 情報 | 利用者への質問 | 初期値 |
| --- | --- | --- |
| 時間 | 今、サーバーを最大 30 分間停止してもかまいませんか? | 必須 |
| サーバー | すべてのサーバーを新しいバージョンにしますか? | すべて |
| ゲームイメージ | インストールスクリプトが新しいイメージを知らせた場合だけ: ゲームイメージも交換しますか? [ゲームイメージの交換](operate.md#ゲームイメージの交換)を見ます。 | いいえ |

先にすべてのワールドをバックアップし、サーバーを停止します。その後、インストールのときと同じ方法で最新のインストールスクリプトを取得して実行します。

### 起動、停止、セーブ、バックアップ、復元

文書: [基本コマンド](operate.md#基本コマンド)、[ワールドのバックアップと復元](operate.md#ワールドのバックアップと復元)

| 情報 | 利用者への質問 | 確認方法 |
| --- | --- | --- |
| サーバー | どのサーバーですか? | `astroctl list`。1 台だけなら質問しません。 |
| 参加者 | 参加者がいます。接続を切ってもかまいませんか? | `astroctl players <ID>` |
| 復元するバックアップ | どのバックアップですか? 日付とセーブの一覧を見せます。 | `ls ~/.astroneer/backup`、次に `--apply` なしの `astroctl restore` |

### プレイヤーと管理者

文書: [管理者の登録](operate.md#管理者の登録)、[ゲームのコマンド](astroctl.md#ゲームのコマンド)

| やりたいこと | 利用者への質問 | コマンド |
| --- | --- | --- |
| 管理者の登録 | Steam プロフィールの URL または 17 桁の番号。表示名ではできません。サーバーを再起動してもかまいませんか? | `astroctl admin <ID> <プロフィール> --context <コンテキスト>`、次に `--apply` を追加 |
| 管理者の解除 | 上と同じ | 上のコマンドに `--remove` を追加 |
| 決めた人だけが参加 | 所有者も含め、参加するすべての人がゲームで使う名前 | 1 人ずつ `astroctl category <ID> <名前> whitelisted --wait`、次に `astroctl whitelist <ID> on --wait` |
| 参加者を退出させる | 誰ですか? 名前を見せます。 | `astroctl kick <ID> <プレイヤー ID> --wait` |
| ブロック | 誰ですか? 名前でブロックするので、同じ名前の別の人も参加できなくなることがあります。 | `astroctl category <ID> <名前> blacklisted --wait` |

### ゲーム設定

文書: [サーバー設定](settings.md)

サーバー、変更する項目、新しい値、数分間停止してもよいかを質問します。ここでもパスワードは秘密です。利用者がゲームの **Server Admin** メニューか、サーバーの設定ファイルに自分で入力します。

### ノードとストレージ

文書: [ノードとストレージ](cluster.md)。ノードの追加と削除、Longhorn と OpenEBS のインストール、ワールドの移動に必要な質問とコマンドがあります。

### すべて削除

文書: [削除](install.md#削除)

先に確認します。`astroctl list`、サーバーごとに `astroctl players <ID>`、`kubectl get nodes`、`kubectl get namespaces` を実行します。

| 設定 | 利用者への質問 | 使える値 | 初期値 |
| --- | --- | --- | --- |
| 承認 | K3s や astroctl も含めてすべて削除します。すべてのサーバーのワールドも消えます。本当に削除しますか? | 必須。項目を見た後のはっきりした同意 | |
| `BACKUP` | 先にワールドをバックアップしますか? | `yes` または `no`。`no` ならワールドは消えます。 | `yes` |
| `REMOVE_NODE` | Node.js も削除しますか? ほかのプログラムが使っている可能性があります。 | `yes` または `no` | `no` |
| `NODE2_DISTRO` | WSL でノードが 2 台の場合だけ: ノード 2 も削除しますか? | ディストリビューション名。空なら残します。 | 残す |

その前に、[自分で追加したノード](cluster.md#ノードを削除する)と[ほかのストレージ](cluster.md#ストレージを削除する)を削除します。残っていると、削除スクリプトは始まりません。WSL のノード 2 は異なります。`bash` の前に `NODE2_DISTRO=<名前>` を書くと、スクリプトが一緒に削除します。

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh
ASTROCTL_LANG=ja BACKUP=yes REMOVE_NODE=no bash ubuntu-uninstall.sh --yes
```

バックアップファイルの場所、キーの入った `~/.astroneer/.env` が残っていること、Playit アカウントのエージェントとトンネルはそのままであることを利用者に伝えます。
