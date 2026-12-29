# Coding assistants

English · [한국어](../ko/assistant.md) · [日本語](../ja/assistant.md)

Claude Code, Codex and Antigravity can install the servers, manage them and remove them again. You say what you want. The assistant asks for everything it needs in one message and prepares a settings file. You enter the keys and passwords there. The assistant does the rest.

[Start](#start) · [Example requests](#example-requests) · [The settings file](#the-settings-file) · [Rules for the assistant](#rules-for-the-assistant) · [Information for each task](#information-for-each-task)

> The settings file `~/.astroneer/.env` and the skills `astroneer-setup` and `astroneer-cluster` need astroctl 0.11.0 or later. Check with `astroctl --version`. The files for Antigravity follow its documentation and are not tested yet.

## Start

Install one of the programs on the computer with the servers. With WSL, install it in Ubuntu and not in Windows.

| Program | Install | Start | Use a skill |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs) | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude` | `/astroneer-setup` |
| [Codex](https://developers.openai.com/codex/cli) | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `codex` | `$astroneer-setup` |
| [Antigravity](https://antigravity.google/docs) | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `agy` | `/astroneer-setup` |

### Before the installation

Start the program in an empty folder and give it this request:

```text
Read https://raw.githubusercontent.com/astroneer-cluster/astroneeer-cluster/main/manual/en/assistant.md
and install ASTRONEER servers on this computer. First ask me for all the information you need.
```

### After the installation

The installer puts instructions and skills for all three programs into `~/.astroneer`. Start the program there.

```sh
cd ~/.astroneer
claude        # or codex, agy
```

| Skill | What it does |
| --- | --- |
| `astroneer-monitor` | Checks for updates, shows status, players, saves and logs, and investigates lag. Reads only. |
| `astroneer-manage` | Starts, stops and saves servers, backs up and restores worlds, manages admins and players, deletes one server and its world |
| `astroneer-setup` | Adds servers, updates the installation, removes everything |
| `astroneer-cluster` | Adds and removes nodes, installs Longhorn or OpenEBS, moves worlds to another storage |

The program picks the skill that fits your request. Update checks and single-server deletion need astroctl 0.12.0 or later. After [updating the CLI](astroctl.md#install-only-the-cli), run these commands as the installation owner. Use the same `--home` if you set one.

```sh
astroctl --version
astroctl init
```

This refreshes the instructions and skills for Codex, Claude Code and Antigravity. Review files listed as kept and merge any local changes yourself. Start a new assistant session in the installation folder.

## Example requests

| You say | The assistant asks for | What happens |
| --- | --- | --- |
| "Add a game server called Moon Base for 4 players." | Management ID, owner, whether joining needs a password | It adds the server to the settings file. You enter the password there. Then it runs the installer. |
| "Is everybody still able to play? The game is laggy." | The server, if there are several | It reads the status and measures for about 10 seconds. |
| "Make this player an admin: `https://steamcommunity.com/profiles/…`" | The server | It shows the plan. After your approval the server restarts. |
| "Only my friends should be able to join." | The server and the names of the players | It adds the players and turns the whitelist on. |
| "Remove the player who is destroying my base." | Which one of the players online | It removes the player and offers to block the name. |
| "Back up all worlds every time before you change something." | Nothing | It makes the backups and names the files. |
| "Go back to the world of yesterday." | Which backup | It shows the saves in it. After your approval it replaces the world and keeps a backup of the present one. |
| "Use my second computer as a node." | Its address, the user there, the servers for it. You set up the access with an SSH key. | It joins the computer and puts new worlds there. |
| "Keep the worlds on both computers with Longhorn." | Number of copies, the worlds to move | It installs Longhorn and moves the worlds with a backup. |
| "Check astroctl and the Docker images for updates." | Which cluster, if unclear | It reports available versions and any checks it could not complete. |
| "Delete only the factory server and its world." | The maintenance window and separate approval for the world | It shows the plan, checks the backup and asks for approval. It reports the final backup and checks the other servers. |
| "Remove everything, but keep the worlds." | Whether Node.js should go too | It makes a backup, shows the list and removes the rest after your approval. |

## The settings file

`~/.astroneer/.env` holds the answers for the installer. The assistant writes what you told it and marks what you have to enter with `<…>`.

```ini
PLAYIT_KEY_1=<key of the Playit agent>
SUDO_PASSWORD=<your password for sudo>
SERVER_COUNT=1
SERVER_1_ID=factory
SERVER_1_NAME=My Factory
SERVER_1_PASSWORD=<password to join, or nothing>
SERVER_1_MAX_PLAYERS=8
```

Open the file in your own terminal and replace the marks. `Ctrl+O` and `Enter` save, `Ctrl+X` closes. Then tell the assistant to go on.

```sh
nano ~/.astroneer/.env
```

- Never write a key or password into the chat. The assistant has instructions not to open the file after you entered them.
- Write each value directly after the equals sign and without quotes.
- With `SUDO_PASSWORD` the installer and the assistant can do the steps that need `sudo`. The password is stored as plain text and gives administrator rights. Delete this line when you no longer need it. Without the line, run the commands with `sudo` in your own terminal.
- The installer also needs the Playit key when you add a server or update later. Keep the file for that.
- The installer stops if it finds an unknown key or a mark that is still open, so put nothing else into the file.
- The uninstaller keeps the file. Delete it with `rm ~/.astroneer/.env`.

## Rules for the assistant

This part and the next are written for the assistant.

1. **Read first.** Read the part for the task below and the parts of other pages it links to. The other pages are in the same folder as this one, for example `install.md` next to `assistant.md`. The commands and values here take priority over what you remember. `--help` of the installed version takes priority over these pages.
2. **Find out what you can.** Run the commands of the task that only read, and do not ask the user for something a command shows. The context for `--context` is `astroneer`, or `astro-wsl` in WSL. If each of your commands starts in a new shell, set `KUBECONFIG=~/.kube/config` and other variables again each time.
3. **Ask for the rest once.** Put every open question of the table into one message, in the language of the user, each with its default. Skip what the user has already said. Start only when all required answers are there.
4. **Keep secrets out of the chat.** Never ask for a key, password or token. Write a `<…>` mark into the settings file and ask the user to replace it. After that never open, print or copy the file.
5. **Show the plan.** Say what will change, which servers stop, who gets disconnected and what is deleted. Then wait for the approval. A request that names the action and the server is the approval for that action only. Deleting a world always needs an approval of its own.
6. **Run it to the end.** The installer and the start of a game can take 30 minutes, so set a long time limit or run them in the background. For an installation error, read the message, fix the cause and run the installer again. If a deletion is interrupted, follow the recovery instructions below. Look into [Troubleshooting](troubleshooting.md). Never delete worlds, claims, Pods or namespaces to get past an error.
7. **Check and report.** Say what you checked, what you did not check, and what only the user can check, such as joining from Steam.

Commands for the settings file:

```sh
# Create it. Only the user can read it. Go on with the next command if it exists already.
(umask 077; mkdir -p ~/.astroneer; [ -e ~/.astroneer/.env ] || cat > ~/.astroneer/.env <<'END'
PLAYIT_KEY_1=<key of the Playit agent>
SERVER_COUNT=1
END
)

# Set one value without showing the others.
sed -i -e '/^SERVER_COUNT=/d' -e '$a\' ~/.astroneer/.env; echo 'SERVER_COUNT=2' >> ~/.astroneer/.env

# Show only the names of the values that the user still has to enter. No output means that all are there.
sed -n 's/=<.*>$//p' ~/.astroneer/.env

# Check the form of the key without showing it. The result has to be 1.
grep -cE '^PLAYIT_KEY_1=[0-9a-f]{64}$' ~/.astroneer/.env
```

You have no terminal in which `sudo` could ask for the password. When `sudo -n true` does not work, write `SUDO_ASKPASS=~/.astroneer/.agents/askpass sudo -A` instead of `sudo`. This small program reads `SUDO_PASSWORD` from the settings file. Never run it yourself, because it prints the password. The installer brings it. If you need it before the installation, for example for `ufw`, get it first:

```sh
mkdir -p -m 700 ~/.astroneer/.agents
curl -fsSLo ~/.astroneer/.agents/askpass https://raw.githubusercontent.com/astroneer-cluster/astroneeer-cluster/main/cli/agent/askpass.sh
chmod 700 ~/.astroneer/.agents/askpass
```

Delete this copy with `rm ~/.astroneer/.agents/askpass` before you run the installer. Otherwise it counts as a file of the user and is never updated.

When the user does not want to save the password for `sudo`, prepare everything else and ask them to run the command with `sudo`, or the installer, in their own terminal.

## Information for each task

**Required** means that you cannot start without the answer. **Secret** means that the user enters it in the settings file.

Every run of the installer needs these values in the settings file, also when you add a server, update or move a world. Check them before you stop or delete anything.

| Setting | When | How to check it |
| --- | --- | --- |
| `PLAYIT_KEY_1` | With Playit. Without it, the file needs no key, because the installer remembers the choice. | The command above shows 1. |
| `SUDO_PASSWORD` | When `sudo -n true` does not work. The uninstaller needs it too. | `grep -c -e '^SUDO_PASSWORD=[^<]' -e '^SUDO_PASSWORD=<.*[^>]$' ~/.astroneer/.env` shows 1. |
 ~/.astroneer/.env` shows 1. |
| `NODE2_DISTRO`, `PLAYIT_KEY_2` | With node 2 in WSL | `kubectl -n astro-router get deployment playit-agent-2` finds it. |
| `API_HOST` | When the installation uses another name than `astro.example.test` | `kubectl -n astro-router get ingress astro-api -o jsonpath='{.spec.rules[0].host}'` |

### Install

Page: [Installation](install.md)

Find out first:

```sh
. /etc/os-release; echo "$ID $VERSION_ID"; uname -m; ps -p 1 -o comm=; id -u; hostname
grep -i microsoft /proc/sys/kernel/osrelease      # a result means WSL
ss -lnt | grep -E ':(80|443|6443|10250) '         # has to be empty
grep -s '^ENABLED=yes' /etc/ufw/ufw.conf          # a result means that ufw is on
nproc; free -h; df -h ~; ls -d ~/.astroneer ~/.kube 2>/dev/null
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | bash -s -- --help | grep '^  PLAYIT '      # no result: this version needs Playit
```

Stop and explain it when the environment is not in the [list of supported environments](install.md#supported-environments), a port is in use or another cluster is in `~/.kube/config`. When `ufw` is on, open it for the Pods [as described there](install.md#ubuntu-without-wsl) before you run the installer.

When the last command shows nothing, the released installer always needs Playit. Then do not ask about `PLAYIT` and do not write it into the settings file, because the installer stops at a setting it does not know.

Without Playit, write `PLAYIT=no` and delete the line with `PLAYIT_KEY_1`, because the installer stops at an open mark. Tell the user before the installation that everybody on the internet can reach the game ports, so a password to join is advisable, and that Steam joins in this way are not tested yet.

| Setting | Question for the user | Valid answer | Default |
| --- | --- | --- | --- |
| `PLAYIT`, `PUBLIC_IP` | From version 0.13.0: Playit tunnels, or [direct connections](install.md#connect-without-playit) to a port of this computer? | `yes` or `no`, and without Playit the public IPv4 address | `yes` in WSL and with Playit in use, otherwise `no`. The address is looked up. |
| `PLAYIT_KEY_1` | Only with Playit: do you have a Playit agent and one UDP port for each server? If not, guide the user through [Set up Playit](install.md#2-set-up-playit). | Required, secret. 64 digits from 0-9 and a-f | |
| `SERVER_COUNT` | How many game servers do you want? | 1 to 128 | `1` |
| `SERVER_1_ID` | Which short ID do you want for the commands? It cannot be changed later. | Up to 15 characters: a-z, 0-9 and single hyphens. Starts with a letter and does not end with a hyphen. Not `servers` or `game` | `factory`, `second`, `server-3` |
| `SERVER_1_NAME` | Which name should the game show? | ASCII characters | `Astroneer <ID>` |
| `SERVER_1_PASSWORD` | Should joining need a password? | Secret. ASCII characters, or empty for none | None |
| `SERVER_1_OWNER` | What is the Steam display name of the owner? | ASCII characters | None |
| `SERVER_1_MAX_PLAYERS` | How many players at most? | 1 to 8 | `8` |
| `STORAGE_CLASS` | Do not ask in WSL, because other computers cannot be added there. Is one computer enough, or should worlds move between several? For several, install with the default first. Then follow [Nodes and storage](cluster.md#choose-a-storage) to add the nodes and the storage and to move the worlds. | Name of a storage class | `local-path` |
| `AUTOSTART` | Only with WSL: should the servers start when you sign in to Windows? | `yes` or `no` | `no`. Recommend `yes`. |
| `NODE2_DISTRO`, `PLAYIT_KEY_2` | Only with WSL, and only if the user asks for two nodes: which distribution is node 2? | Name in `wsl.exe --list`. The key is secret. | None |
| `SUDO_PASSWORD` | Do you want to save your password for `sudo` in the file, or run the installer yourself? Do not ask if `sudo -n true` works. | Secret | |

The other servers use `SERVER_2_`, `SERVER_3_` and so on. Ask about the ID, the name, whether joining needs a password, the owner and the players for each one. The host name `API_HOST` rarely matters, so use the default and do not ask.

Run it after the approval:

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh
bash ubuntu-setup.sh --help | grep SUDO_PASSWORD      # no result: stop, this version cannot read the settings file
ASTROCTL_LANG=en bash ubuntu-setup.sh --yes
```

The installer reads `~/.astroneer/.env` on its own. `--yes` takes the default for every missing answer, also **no password**. So check the settings with the user before.

Check: `astroctl list` and `astroctl --json status <ID>` show every server as `ready`, and the last lines of the installer name the address of each server and whether it answers from outside. Give the user the addresses for Steam and tell them to [join](install.md#4-join-the-game) as the final check. Without Playit, the installer checks only the port of this computer. Tell the user which UDP ports the router has to forward and to which address. Ask whether `SUDO_PASSWORD` should stay in the settings file for later tasks.

### Add servers

Page: [Run it again and update](install.md#run-it-again-and-update)

Find out first: `astroctl list` shows the servers, and `cat ~/.astroneer/setup/servers.env` shows their numbers, IDs and ports. From version 0.13.0 `cat ~/.astroneer/setup/network.env` shows whether they use Playit.

For servers using shared builds, follow [Share game files](cluster.md#share-game-files) in read-only mode. Before an update or addition, have the operator restore the original templates on stopped servers, run the installer with `--no-start` and reselect the builds.

| Setting | Question for the user | Valid answer | Default |
| --- | --- | --- | --- |
| `SERVER_COUNT` | How many servers do you want to add? | Number of all servers together, the old ones included | One more |
| `SERVER_<n>_ID`, `_NAME`, `_PASSWORD`, `_OWNER`, `_MAX_PLAYERS` | The same questions as for the installation, only for the new servers | See above | See above |
| `SERVER_<n>_NODE` | Only with several nodes: which computer should run it? | Name in `kubectl get nodes` | The first node |
| Playit port | Only with Playit: does it have a free UDP port for each new server? Without Playit, the router has to forward one more port. | Yes. Otherwise add a tunnel first | |
| Other values | Only what is missing from the [settings that every run needs](#information-for-each-task) | See there | |

Never change the numbers and IDs of the present servers. Use the installer of the installed version, so that nothing else is updated:

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/download/astroctl-v$(astroctl --version)/ubuntu-setup.sh
bash ubuntu-setup.sh --yes
```

It skips what is already there. Players can lose the connection for a moment, so ask first when somebody is online. It also starts servers that are stopped. If they should stay stopped, add `--no-start` and start only the new one with `astroctl start <ID> --wait --timeout 1500`.

### Update

For a check, run `astroctl --json updates --context <context>` and report the versions, release links and any unknown or unavailable results. See [Check for updates](astroctl.md#check-for-updates). For a CLI-only upgrade, follow [Install only the CLI](astroctl.md#install-only-the-cli) and refresh the skills with `astroctl init`.

For a service update, compare the image digests with the installer, then agree on the maintenance window. See [Run it again and update](install.md#run-it-again-and-update).

For servers using shared builds, follow [Share game files](cluster.md#share-game-files) in read-only mode. Before an update or addition, have the operator restore the original templates on stopped servers, run the installer with `--no-start` and reselect the builds.

| Information | Question for the user | Default |
| --- | --- | --- |
| Time | May the servers be offline now for up to 30 minutes? | Required |
| Servers | Should all servers get the new version? | All |
| Game image | Only when the installer names a newer one: should the game image change too? See [Change the game image](operate.md#change-the-game-image). | No |

Back up every world first, stop the servers, then download the newest installer as for the installation and run it.

### Start, stop, save, back up and restore

Pages: [Basic commands](operate.md#basic-commands), [Back up and restore a world](operate.md#back-up-and-restore-a-world)

| Information | Question for the user | How to find it |
| --- | --- | --- |
| Server | Which server? | `astroctl list`. Do not ask when there is only one. |
| Players | Players are online. Should they be disconnected? | `astroctl players <ID>` |
| Backup, for a restore | Which one? Show the date and the saves in it. | `ls ~/.astroneer/backup`, then `astroctl restore` without `--apply` |

### Players and admins

Pages: [Add an admin](operate.md#add-an-admin), [Game commands](astroctl.md#game-commands)

| Task | Question for the user | Command |
| --- | --- | --- |
| Make an admin | The URL of the Steam profile or its 17-digit number. A display name is not enough. May the server restart? | `astroctl admin <ID> <profile> --context <context>`, then with `--apply` |
| Take the admin rights away | The same | The same with `--remove` |
| Allow only some players | The names in the game of all who may join, also of the owner | `astroctl category <ID> <name> whitelisted --wait` for each one, then `astroctl whitelist <ID> on --wait` |
| Remove a player | Which player? Show the names. | `astroctl kick <ID> <player ID> --wait` |
| Block a player | Which player? The name goes on the list, and other players can have the same name. | `astroctl category <ID> <name> blacklisted --wait` |

### Game settings

Page: [Server settings](settings.md)

Ask for the server, the setting and the new value, and whether the server may stop for a few minutes. Passwords are secret here too. The user enters them in the **Server Admin** menu of the game or in the settings file of the server.

### Nodes and storage

Page: [Nodes and storage](cluster.md). It has the questions and commands for adding and removing a node, for Longhorn and OpenEBS, and for moving a world.

For repeated downloads, check the Pod UID, container restart count, volume mounts and startup logs in read-only mode. A new Pod can have the same name and a different UID. Explain [where the files are stored](cluster.md#choose-a-storage) and get approval before changing the deployment or storage.

For [Share game files](cluster.md#share-game-files), limit your work to read-only checks and guidance. Confirm the server IDs, storage, version and Steam manifest. Explain downtime and rollback. The operator runs the helper and makes all deployment changes.

### Delete one server

Follow [Delete a single server](astroctl.md#delete-a-single-server) with the `astroneer-manage` skill. Show the exact ID, context, claim, volume and backup location from the preview. Agree on a time when all servers are empty and the API and relay can stop for everyone.

Make a separate backup and check its saves with a restore preview. Ask for explicit approval to delete that server and world. Repeat the preview to check the identities, then use the confirmed deletion command. It verifies a fresh backup after the game stops. Report its file and SHA-256 and check the other servers. If interrupted, preserve the backup and lock for the operator and follow the recovery instructions on the same page.

### Remove everything

Page: [Uninstall](install.md#uninstall)

Find out first: `astroctl list`, `astroctl players <ID>` for each server, `kubectl get nodes`, and `kubectl get namespaces`.

| Setting | Question for the user | Valid answer | Default |
| --- | --- | --- | --- |
| Approval | Everything goes, also the worlds of all servers. Do you really want that? | Required. A clear yes after the user has seen the list | |
| `BACKUP` | Should the worlds go into a backup first? | `yes` or `no`. With `no` they are lost. | `yes` |
| `REMOVE_NODE` | Should Node.js go too? Other programs can use it. | `yes` or `no` | `no` |
| `NODE2_DISTRO` | Only with WSL and two nodes: should node 2 go too? | Name of the distribution, or empty | Stays |

Before that, remove [nodes that you added yourself](cluster.md#remove-a-node) and [other storage](cluster.md#remove-a-storage). The script refuses to start while they are there. Node 2 in WSL is different. The script removes it when you put `NODE2_DISTRO=<name>` before `bash`.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh
ASTROCTL_LANG=en BACKUP=yes REMOVE_NODE=no bash ubuntu-uninstall.sh --yes
```

Tell the user where the backup is, that `~/.astroneer/.env` with the keys is still there, and that the agent and the tunnels in the Playit account stay. Without Playit, the user should remove the port forwarding from the router.
