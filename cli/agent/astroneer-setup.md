---
name: astroneer-setup
description: Add Astroneer dedicated servers to this computer, update the installation, renew its certificates, or remove everything. Asks for the missing information first and keeps keys and passwords in the settings file. Use for requests such as 게임 서버 추가, 서버 늘리기, 업데이트, 재설치, 인증서 갱신, 전체 삭제 or 제거.
---

# Add servers, update or remove the installation

## Read the manual first

The manual of the installed version is on this computer, in `en`, `ko` and `ja`:

```sh
manual=$(npm root -g)/@mirolab/astroctl/manual/en; ls "$manual"
```

| Task | Read in this order |
| --- | --- |
| Add servers | `assistant.md`, parts "Rules for the assistant" and "Add servers", then `install.md`, part "Run it again and update" |
| Update, renew certificates | `astroctl.md`, part "Check for updates", then `assistant.md`, part "Update", and `install.md`, part "Run it again and update" |
| Remove everything | `assistant.md`, part "Remove everything", then `install.md`, part "Uninstall" |

## Fill the gaps before you start

1. Find out what a command can tell: `astroctl list`, `astroctl players SERVER`, `astroctl --version` and `cat ~/.astroneer/setup/servers.env`, which has the numbers, IDs and ports of the servers and no secrets. `~/.astroneer/setup/network.env` shows whether the installation uses Playit. Without this file it does.
2. Compare the request with the table of the task in `assistant.md`. Ask for everything that is still open in one message, each with its default. Do not ask for what the user has already said.
3. For a new server that is the ID, which cannot be changed later, the name in the game, whether joining needs a password, the owner and the maximum number of players. With Playit, also ask whether it has a free UDP port for the server. With `PLAYIT=no` in `~/.astroneer/setup/network.env`, tell the user which UDP port the router has to forward.

## The settings file

`~/.astroneer/.env` has the answers for the installer. Create it if it is missing, and set values without showing the file:

```sh
(umask 077; [ -e ~/.astroneer/.env ] || touch ~/.astroneer/.env)
sed -i -e '/^SERVER_COUNT=/d' -e '$a\' ~/.astroneer/.env; echo 'SERVER_COUNT=2' >> ~/.astroneer/.env
cut -s -d= -f1 ~/.astroneer/.env              # names of the values that are there. Keep -s, it hides lines without a name.
sed -n 's/=<.*>$//p' ~/.astroneer/.env        # names of the values that the user still has to enter
```

- For keys and passwords write a mark such as `SERVER_2_PASSWORD=<password to join, or nothing>`. Ask the user to replace it in their own terminal with `nano ~/.astroneer/.env` and to tell you when it is done. Never ask for the value in the chat.
- Every run needs the values in the first table of `assistant.md`, part "Information for each task": `PLAYIT_KEY_1` unless `PLAYIT=no`, `SUDO_PASSWORD` unless `sudo -n true` works, `NODE2_DISTRO` and `PLAYIT_KEY_2` with a second node in WSL, and `API_HOST` when the installation uses its own name.
- To change between Playit and direct connections, set `PLAYIT` and read "Connect without Playit" in `install.md`. All servers have to be stopped, because their addresses change. Never change it without the request of the user.
- `SERVER_COUNT` is the number of all servers together. Match each number to the ID in `setup/servers.env`. After a deletion, the remaining servers may have new numbers. Have the user reconcile private settings in `.env` before rerunning the installer. Keep retired IDs and ports reserved.

## Check the scope of an update

Use `astroctl --json updates --context CONTEXT` and the `astroneer-monitor` skill. Report the releases first. For a CLI-only update follow "Install only the CLI" in `astroctl.md`, then run `astroctl --version` and `astroctl init` as the installation owner. Check for files kept because of local changes. Finish here.

For service images, compare the reported digests with the target installer before planning the outage. The installer preserves game images. For a requested game image change, follow "Change the game image" in `operate.md` for each stopped static server. Check the installed versions again after the update.

Before rerunning the installer, including to add a server, check for `prepare-build`. For each stopped server using it, record the selected build and have the operator restore its original Pod template before the installer runs. Use `--no-start` and have the operator reselect the build and check the mounts before starting the server. Follow `cluster.md`. Run `astroctl init` explicitly to see which assistant files were kept, since the installer can continue after an initialization error.

## Run it

Show the plan and get the approval first. To add a server, use the installer of the installed version, so that nothing else is updated:

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/download/astroctl-v$(astroctl --version)/ubuntu-setup.sh && bash ubuntu-setup.sh --yes
```

It also starts servers that are stopped. If they should stay stopped, add `--no-start` and start only the new one. For an update use the newest installer:

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh && bash ubuntu-setup.sh --yes
```

It can take 30 minutes, because every new game downloads its files. Run it in the background or with a long time limit. After an error, fix the cause and run the same command again. It skips what is done.

Before an installation update, back up every world with `astroctl backup SERVER --context CONTEXT` and stop the servers with `astroctl stop SERVER --wait`.

## Remove everything

For one server use the `astroneer-manage` skill and its `astroctl delete` procedure. Use the uninstaller only for an explicit request to remove the whole installation. Show the servers, the players online and the backup setting, and wait for a clear yes.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh
BACKUP=yes REMOVE_NODE=no bash ubuntu-uninstall.sh --yes
```

It refuses to start while other nodes, Longhorn, OpenEBS or other programs are in the cluster. Use the skill `astroneer-cluster` for them first. This folder and this skill are gone afterwards. Only the backups, `.env` and files that the user changed stay.

## Result

Check `astroctl list` and `astroctl status SERVER` for each server. Report the address and port of each new server, what you checked, and that the user should join from Steam as the final check.

Manual: [English](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/assistant.md), [Korean](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ko/assistant.md), [Japanese](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ja/assistant.md)
