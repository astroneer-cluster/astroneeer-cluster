---
name: astroneer-manage
description: Start, stop, restart, save, back up and restore the Astroneer dedicated servers on this computer and manage their players, admins and worlds with astroctl. Use when something should change, for requests such as 서버 시작, 중지, 재시작, 백업, 복원, 관리자 등록, 추방, 화이트리스트 or 월드 변경.
---

# Manage Astroneer servers

Read the options of a command with `astroctl <command> --help` before the first use. `SERVER` is an ID from `astroctl list` and `CONTEXT` a name from `kubectl config get-contexts -o name`.

## Before a change

Fill the gaps first and ask for everything that is missing in one message:

| Task | Needed from the user | Find it out yourself |
| --- | --- | --- |
| Start, stop, restart, save, back up | The server, if there are several | `astroctl list` |
| Restore | Which backup. Show the dates and the saves. | `ls ~/.astroneer/backup`, `astroctl restore` without `--apply` |
| Make an admin, or take the rights away | The URL or the 17-digit number of the Steam profile. A display name is not enough. | |
| Remove or block a player | Which player. Show the names. | `astroctl players SERVER` |
| Let only some players join | The names of all players who may join, also of the owner | `astroctl players SERVER` for those who are online |
| Change a setting of the game | The setting and the new value. A password only through a file of the user, never in the chat. | The page `settings.md` of the manual |

Then:

1. `astroctl --json status SERVER` and `astroctl --json players SERVER` show the state now.
2. Tell the user what happens to the players and get the approval, as `AGENTS.md` describes.
3. Make a backup before a change to the world: `astroctl backup SERVER --context CONTEXT`.
4. Check the players once more right before a stop.

## Commands

| Task | Command | Effect |
| --- | --- | --- |
| Save | `astroctl save SERVER --wait` | None for players |
| Back up | `astroctl backup SERVER --context CONTEXT` | None for players. Writes a `tar.gz` file to `~/.astroneer/backup`. |
| Start | `astroctl start SERVER --wait --timeout 1500` | Takes several minutes, because the game files are downloaded again |
| Stop | `astroctl stop SERVER --wait` | Saves and disconnects everybody |
| Restart | `astroctl restart SERVER --wait --timeout 1500` | Disconnects everybody for several minutes |
| Restore a backup | `astroctl restore SERVER --context CONTEXT --file FILE` | With `--apply` it stops the server, backs up the current world, replaces the saves and starts again |
| Make an admin | `astroctl admin SERVER PROFILE --context CONTEXT` | With `--apply` it restarts the server. `PROFILE` is the URL or the 17-digit number of a Steam profile. `--remove` takes the rights away. |
| Remove a player | `astroctl kick SERVER PLAYER_ID --wait` | Disconnects this player. The ID is in `astroctl players SERVER`. |
| Category of a player | `astroctl category SERVER PLAYER_NAME CATEGORY --wait` | `unlisted`, `whitelisted`, `blacklisted`, `admin`, `pending` or `owner`. It goes by the name, which several players can share, and takes ASCII characters only. For admins use `astroctl admin`. |
| Whitelist | `astroctl whitelist SERVER on --wait` | Only listed players can join |
| Another world | `astroctl world load SERVER NAME --wait` | Replaces the running world with another save. Expect everybody to be disconnected and save first. |
| New world | `astroctl world create SERVER NAME --wait` | Not reliable. In tests with game version 1.47.12.0 the game process ended. Back up first and tell the user. |

- A restore and an admin change refuse to run while somebody is online. Never stop the server first to get around that. Ask the user.
- A stopped server stays stopped after a restore or an admin change.
- The new admin has to join and see **Server Admin** in the menu of the game. Only that proves it.
- `astroctl shutdown` ends only the game process, which starts again. Use `stop` to stop a server.
- To add a server, update or remove the installation use the skill `astroneer-setup`. For nodes and storage use `astroneer-cluster`.
- `cluster deploy`, `cluster upgrade`, `cluster bootstrap`, `certificate` and `playit setup` change the installation. Read `astroctl cluster explain` and the manual first, and discuss the plan with the user.

## Result

- With `--wait` the command ends with the final state. `succeeded` and exit code 0 mean success.
- `save` can end with `unknown`, the reason `save_could_be_automatic` and exit code 1. Compare the `date` in `astroctl saves SERVER`, which is in UTC, with the time of the command. A newer save is a success.
- When the time limit is over or the answer is lost, look the operation up first: `astroctl operation SERVER ID --wait`. Never send the same change again with a new key.
- HTTP 409 means that another operation still runs, the server is not ready, or a key was used for a different request. A stop is refused while a start still waits for the game, which takes 15 minutes at most. `astroctl start SERVER --wait --timeout 1500` joins a running start and shows how it ends. Never get around a 409 with `kubectl`.
- After a start or restart, `local.state` must be `ready` and the name of the world must be the expected one.
- When a restore fails, its message says whether the world changed and where the backup of the previous world is. Pass that on word for word.

Report what changed, how you checked it, the file of a new backup, and what only the user can check in the game.

Manual: [English](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/operate.md), [Korean](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ko/operate.md), [Japanese](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ja/operate.md)
