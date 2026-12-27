---
name: astroneer-monitor
description: Check Astroneer server health and available astroctl and Docker image updates without changing anything. Use for server status, players online, saves, backups, logs, resource use, connection problems, lag and regular checks, and for requests such as 업데이트 확인, 서버 상태, 접속자, 모니터링, 로그, 랙 or 접속이 안 돼요.
---

# Monitor Astroneer servers

Only read here. Use the skill `astroneer-manage` for a change. `SERVER` is an ID from `astroctl list` and `CONTEXT` a name from `kubectl config get-contexts -o name`.

## Quick check

```sh
astroctl list
astroctl --json status SERVER
astroctl --json players SERVER
astroctl --json saves SERVER
astroctl doctor --context CONTEXT
kubectl --context CONTEXT get pods -A
```

Read the exit code, states and fields, because sentences change with the language.

| Field of `status` | Meaning |
| --- | --- |
| `local.state` | `ready` is good. `starting` is normal for several minutes after a start. `degraded` means repeated failures, see `local.reason`. |
| `local.checked_at` | Time of the last check in UTC. An old time means that the checker is stuck. |
| `external.state` | Always `unknown`. Nothing tests the connection from outside. |
| `world.online_players`, `world.max_players` | Players now and the limit. |
| `average_fps` | Low without players, which is normal. It matters only while somebody plays. |

Right after a start the state can already be `ready` while `world.name` is empty and the numbers make no sense. Look again after a minute. When the game never gets a world name and its container restarts again and again, read its log with `--previous`.

`date` in `saves` is in UTC. The game saves every 15 minutes by default, so an older date on a running server deserves a look.

## Check for updates

Use `astroctl --json updates` for the CLI alone or `astroctl --json updates --context CONTEXT` to include installed images. Interactive cluster status can use cached data for six hours and its notice is absent from JSON.

Check `errors`, `cli.state` and each entry in `images`. Report `available` with the installed version, latest version and release link. Keep control and relay separate and name the server for game and checker images. `installed` includes newer versions. Flag `unknown` for manual identification and `unavailable` for another check later. Missing workloads or permission errors leave the result incomplete. Use `astroneer-setup` for an approved update.

## When the status cannot be read

| Error | Next check |
| --- | --- |
| HTTP 503 | `kubectl --context CONTEXT -n astro-servers get statefulset,pod`. `0/0` is a stopped server, `0/1` one that starts or fails. |
| HTTP 401 or 403 | `astroctl auth status` shows the permissions of the token. |
| HTTP 409 | Another operation still runs, or the server is not ready yet. |
| HTTP 404 | Compare the ID with `astroctl list`. |
| Connection failed | `kubectl --context CONTEXT -n astro-router get pods`, then the service of K3s. |

## Details

```sh
kubectl --context CONTEXT -n astro-servers logs SERVER-0 -c game --tail=50
kubectl --context CONTEXT -n astro-servers logs SERVER-0 -c checker --tail=50
kubectl --context CONTEXT -n astro-servers describe pod SERVER-0
kubectl --context CONTEXT get events -A --field-selector type=Warning
kubectl --context CONTEXT top pods -A
astroctl cluster ports --context CONTEXT --namespace astro-servers
df -h ~/.astroneer
ls -l ~/.astroneer/backup
```

K3s itself: `systemctl status k3s --no-pager` and `journalctl -u k3s -n 50 --no-pager`. Use `sudo` as `AGENTS.md` describes only if the log is refused or empty.

## A player cannot connect

1. `status` must be `ready`, the world must have a free place, and `access.whitelist_only` must allow the player.
2. With `PLAYIT=no` in `~/.astroneer/setup/network.env` there is no Playit agent, and steps 3 and 4 do not apply. Instead `astroctl cluster ports --context CONTEXT --namespace astro-router` must show the port of the server as `hostPort` of the relay. The router has to forward this UDP port to the same port of this computer, and `PUBLIC_IP` in that file has to be the present public address. Only the user can look into the router.
3. `astroctl playit status --context CONTEXT` shows whether the key of the tunnel is there. `kubectl --context CONTEXT -n astro-router logs deploy/playit-agent --tail=20` should have `playit connected` and a `tunnel_count` above 0. A warning `SessionNotSetup` together with it is harmless.
4. The firewall of the Playit account may block the public IP of the player. Only the user can look there.
5. Only a real connection with Steam proves that the server can be reached.

## A player reports lag

Read `average_fps` and `fps_history` in `astroctl --json status SERVER` first. About 30 FPS is good while somebody plays. The history counts only samples with players.

On the computer that runs the game, run `astroctl doctor --context CONTEXT --performance SERVER`. It takes about ten seconds, changes nothing and exits with 1 if it could not measure anything.

Read `tick` for the game, `path` for the internal network, `external` for delay outside the server and `thermal` for heat. Each is `ok`, `warning`, `partial` or `unknown`. On WSL, expect `external` to be `partial` when Windows does not answer the ping but a target beyond it does.

A default installation sets no resource requests. Its `qos` is `BestEffort`, and then a measured `tick` is `warning` even without lag. Read `qos`, `thread_percent`, `throttled` and `oom_kill` with `--json`, and do not report `BestEffort` alone as the cause of lag.

## Report

Start with one line per server: state, players, world and time of the last save. Then add only what needs attention, the evidence and one proposal. For regular checks, wait at least a few minutes between them and report changes only.
