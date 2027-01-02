# Operation

English · [한국어](../ko/operate.md) · [日本語](../ja/operate.md)

How to manage your servers after the [installation](install.md). Open a new terminal first. Replace `factory` in the examples with the management ID you chose.

Some commands need the name of the cluster in `--context`. The installer creates these names.

```sh
ctx=astro-wsl      # astroneer on Ubuntu without WSL
```

## Basic commands

```sh
astroctl list                                     # your servers
astroctl status factory                           # state
astroctl players factory                          # who is online
astroctl save factory --wait                      # save
astroctl stop factory --wait                      # stop
astroctl start factory --wait --timeout 1500      # start
```

The server keeps running after the last player leaves. Joining does not start a stopped server. To start or stop it, [sign in](astroctl.md#sign-in) with `operate` permission and use the commands above. Even with `always_on`, automatic recovery respects an explicit `stop`.

- Check that nobody is online before you stop a server. It saves the world once more when it stops.
- By default a new Pod downloads the game files after each stop. The [world stays on its own volume](cluster.md#choose-a-storage). To download each build once and read it from the local SSD, see [Share game files](cluster.md#share-game-files).
- `average_fps` is about 30 with players and about 3 without. A low value without players is not a fault.
- `save` can end with `unknown · save_could_be_automatic` and exit code 1. There is a new save, but the server cannot tell it from an automatic one. Check that the `date` in `astroctl --json saves factory` is later than your command. This time is in UTC.

To remove players, use the whitelist or switch worlds, see [astroctl commands](astroctl.md#game-commands). To retire a game and its world, preview [Delete a single server](astroctl.md#delete-a-single-server).

## Check for updates

```sh
astroctl updates --context "$ctx"
```

Review [the results](astroctl.md#check-for-updates) and [rerun the installer](install.md#run-it-again-and-update) in a maintenance window for service updates. The installer in this release uses [astro-router v0.4.0](https://github.com/astroneer-cluster/astro-router/releases/tag/v0.4.0) for control and relay, along with [astro-checker v0.3.0](https://github.com/astroneer-cluster/astro-checker/releases/tag/v0.3.0). After updating, check the versions with the same command.

`ghcr.io/astroneer-cluster/astro-router@sha256:5b6372dbcb90da483dff7321945bca293700348ff89adfe917960982cc94055c`

`ghcr.io/astroneer-cluster/astro-checker@sha256:67ccfe3903904d111a91596b3a4dab2668f088aa2c66a649cc8c9a3afb9c67ff`

## Back up and restore a world

```sh
astroctl backup factory --context $ctx
ls ~/.astroneer/backup
astroctl restore factory --context $ctx --file ~/.astroneer/backup/<file name>            # show what would happen
astroctl restore factory --context $ctx --file ~/.astroneer/backup/<file name> --apply    # restore
```

`backup` writes the world to one file such as `factory-20261225-150405.tar.gz`. The game keeps running and players can stay online. A running server saves first. If the save cannot be confirmed, no backup is written. Use `--no-save` to back up the last save as it is and `--file` to choose another place.

> A backup contains the server password, so do not share it. Keep a copy on another computer in case this one fails.

If you press Ctrl+C during `backup`, `restore` or `admin`, wait for cleanup to finish. A second Ctrl+C exits immediately. If the helper Pod stays behind, it stops within an hour. Wait for it to stop before trying again on the same world.

Without `--apply`, `restore` only shows the saves in the backup and the steps. With `--apply` it does the following.

1. It stops here if somebody is online or if it cannot tell. If the game does not answer, stop it first with `astroctl stop factory --wait`.
2. It stops a running server.
3. It backs up the current world as `factory-before-restore-<date>-<time>.tar.gz`.
4. It replaces the saved games with those of the backup. Settings such as the server name and password stay as they are.
5. It starts the server again if it was running and checks that the restored save is active. A stopped server stays stopped.

If it fails or you press Ctrl+C before the replacement, the world does not change. The error message says whether the world changed and what state the server is in. If you restored the wrong file, restore the one from step 3.

Version 0.11.0 and later have the option `--with-settings`. It also replaces the settings of the server, such as its name, password and admins, with the ones in the backup. Use it after a new installation or when you [move a world](cluster.md#move-a-world).

You can also use a `worlds-*.tar.gz` file from the uninstaller. To take the world of another server, give the ID in the backup with `--from`.

## Add an admin

Make a Steam account an admin of the game with the URL of its profile or its 17-digit number. Display names are not accepted because several people can have the same one.

```sh
astroctl admin factory https://steamcommunity.com/profiles/<number> --context $ctx            # show the steps
astroctl admin factory https://steamcommunity.com/profiles/<number> --context $ctx --apply    # add
```

The server stops and starts again, so nobody can join for a few minutes. The command refuses to run while somebody is online. When the new admin joins, check that the game menu shows **Server Admin**. If the command succeeded but the menu is missing, open an [issue](https://github.com/astroneer-cluster/astroneeer-cluster/issues).

To take the rights away, add `--remove --apply`. If the whitelist is on, that person can then no longer join. Owners and banned players are not changed.

## Change game settings

The installer writes the game settings only for a new world. After that, change them in the **Server Admin** menu of the game or in the settings file. [Server settings](settings.md) explains how and lists the settings.

## Change the game image

The astroctl 0.19.0 installer uses `ghcr.io/astroneer-cluster/astroneer-game-server` v0.1.2 with Wine 11.23 for new static servers. Running it again keeps each existing image. API-created servers keep their separate image policy. Servers from installers up to 0.9.0 keep the earlier image `ghcr.io/birdhimself/astroneer-server`. When you run the installer again, it shows the command to change it. Worlds and settings are outside the image and stay.

For a server using shared files, keep v0.1.0 and skip the image change below. To change or roll back the Steam build, use the version selection in [Share game files](cluster.md#share-game-files).

**You need astroctl 0.10.0 or later.** Check with `astroctl --version`. Earlier versions change only the image and not the start command, so the game does not start.

```sh
astroctl players factory
astroctl backup factory --context $ctx
astroctl stop factory --wait
astroctl cluster upgrade factory --context $ctx --image ghcr.io/astroneer-cluster/astroneer-game-server@sha256:6fd7a28809de322fe7af9282c64e62dd8d39cd1ffafff64c179aa6d5c8324fce
```

The last command is a preview. Continue like this.

1. Write down the image shown as `previous`. You need it to go back.
2. Run the same command with `--apply`.
3. Start the server with `astroctl start factory --wait --timeout 1500`.

The game files are downloaded again, which can take more than 20 minutes on a slow connection. After 15 minutes you may see `startup_timeout`, but the download continues. Run the start command again when the game is up.

To go back, stop the server and do the same with the earlier image in `--image`. Go back to the earlier image before you use an installer up to 0.9.0 again.

## Find the cause of lag

Run this on the computer that runs the game. It reads for about 10 seconds and changes nothing.

```sh
astroctl doctor --context $ctx --performance factory --profile-fps
```

| Item | Warns when |
| --- | --- |
| Server ticks | FPS below 25 with players, the busiest game thread at 80% or more, the CPU was limited, the game ran out of memory, or there are no resource requests |
| Internal path | UDP errors increase in the game, the relay or the Playit agent |
| External latency | Pings are lost, or take more than 20 ms to the gateway or more than 100 ms to 1.1.1.1 |
| Host temperature | Heat slows the CPU down, or the temperature reaches 90% of its limit |

- The default installation has no resource requests, so server ticks show `Warning` even without players. To find lag, look at `thread_percent`, `throttled` and `oom_kill`. You can set requests [below](#resource-requests-of-the-game).
- `--tunnel <IPv4>` also measures the latency to the address of your Playit tunnel. Pings and game traffic can take different paths.
- Without a sign-in, permission or sensor, an item shows `Partial data` or `Unavailable`.
- The exit code is 1 only when nothing could be measured.

`fps_history` in `astroctl --json status factory` has the lowest and average FPS of the last hour with players. `last_saved_at` needs a separate save log and is empty in the default installation.

## Resource requests of the game

If memory or CPU is short, requests give the game priority. Stop the server first. Use the image that the server has now for `--image`.

```sh
astroctl cluster upgrade factory --context $ctx --image <current image@sha256:...> --game-cpu 500m --game-memory 1Gi
```

Check the preview and add `--apply`. This does not add limits. If the request is larger than what the computer has left, the game does not start.

## Change the Playit key

In Playit, assign the tunnels to the agent of the new key first. If a public address changes, stop that server with `astroctl stop <ID> --wait`. If `~/.astroneer/.env` has `PLAYIT_KEY_1`, enter the new key there, because the installer takes it from the file and does not ask. Then delete the old key and run the installer again.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh &&
  kubectl --context $ctx -n astro-router delete secret playit-agent &&
  bash ubuntu-setup.sh &&
  kubectl --context $ctx -n astro-router rollout restart deploy/playit-agent
```

For the key of node 2, use `playit-agent-2` in both `kubectl` commands. If the installer fails, the running agent keeps the old key only until it restarts. Do not restart WSL or the computer before the installer has succeeded.

## Manage from another computer

From version 0.13.0 the management API also answers at the address of the server computer. Its certificate is valid for that address, and without Playit for the public address too.

1. Install only the CLI on the other computer as described in [Install only the CLI](astroctl.md#install-only-the-cli).
2. Copy `ingress-ca.crt` and `operator.token` from `~/.astroneer/pki` to it over a safe way such as `scp`. Whoever has the token can start and stop your servers. On Linux and macOS, run `chmod 600 operator.token`.
3. Sign in with the address of the server computer. The installer shows it at the end.

```sh
astroctl auth login --url https://192.168.0.10 --ca ingress-ca.crt --token-file operator.token
astroctl list
```

- If the address changes, run the installer again. It renews the certificate.
- Inside your network this needs TCP port 443 of the server computer. Do not forward it in the router unless you need it from the internet. A VPN is safer.
- In WSL only Windows on the same PC reaches it, at `https://127.0.0.1`.

## Keep WSL running

WSL stops a distribution when no window is open, and your servers stop with it. If you answered `yes` to the automatic start, a Windows scheduled task keeps the distribution running. If you answered `no`, run the installer again and answer `yes`.

The task starts when you sign in to Windows. After `wsl.exe --shutdown`, start it yourself in PowerShell.

```powershell
Get-ScheduledTask -TaskName 'Astroneer WSL *' | Start-ScheduledTask
```

`wsl.exe --shutdown` stops every distribution. Check that nobody is online and back up your worlds first.

## Manage servers with a coding assistant

Claude Code, Codex and Antigravity (`agy`) can do everything on this page for you. The installer and `astroctl init` prepare instructions and skills for them in `~/.astroneer`. Install the program yourself on the computer with the servers. With WSL, install it in Ubuntu, not in Windows.

```sh
cd ~/.astroneer
claude        # or codex, agy
```

> Show me the state of the servers and who is online · Back up the world · Find out why nobody can join

[Coding assistants](assistant.md) explains the skills, with examples such as adding a server or an admin, and how to install and remove everything this way.

| File | Contents |
| --- | --- |
| `AGENTS.md`, `CLAUDE.md` | Rules for the assistant. It has to ask before it stops a server or changes a world. |
| `.agents/skills`, `.claude/skills` | `astroneer-monitor` checks status and updates. `astroneer-manage` manages games and deletes single servers. `astroneer-setup` adds servers, updates the installation and uninstalls it. `astroneer-cluster` handles nodes and storage. |
| `.agents/askpass` | Passes the password to `sudo -A` |

Read the command that the assistant wants to run before you approve it. After an update of astroctl, run `astroctl init` again to update these files. Files that you changed stay. The files for `agy` follow its documentation and are not tested yet.

Managing servers normally needs no `sudo`. Save the password in `~/.astroneer/.env` only if the assistant should also do work that needs `sudo`, such as adding a server or restarting K3s. This command does not show the password or keep it in the shell history.

```sh
bash -c 'umask 077; f=~/.astroneer/.env; IFS= read -rsp "sudo password: " p; echo; [ -n "$p" ] || exit 1; touch "$f"; chmod 600 "$f"; sed -i --follow-symlinks "/^SUDO_PASSWORD=/d" "$f"; printf "\nSUDO_PASSWORD=%s\n" "$p" >> "$f"'
```

> The password is stored as plain text and lets the assistant run commands as administrator. When you no longer need it, delete it with `sed -i '/^SUDO_PASSWORD=/d' ~/.astroneer/.env`.
