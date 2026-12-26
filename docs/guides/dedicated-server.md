# Run a server with Docker Compose

This guide is for development and for hosts without Kubernetes. To install servers for players on Ubuntu or WSL 2, use the [installer](../../manual/en/install.md).

Run the ASTRONEER dedicated server on a Linux host with Docker Compose and `birdhimself/astroneer-docker`. The image uses Wine and a modified version of AstroTuxLauncher. Prepare one versioned Windows dedicated server build from Steam (App ID `728470`) and share it read-only across independent Compose projects. The `latest` image supports `linux/amd64` and `linux/arm64` and enables connection encryption by default. [Image README](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md), [Startup script](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/entrypoint.sh), [AstroTuxLauncher installation code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py)

## Verified runtime and server versions

Versions were checked on December 19, 2026. The Docker image's Wine runtime and the dedicated server distributed through Steam update independently.

| Component | Verified version | Evidence |
| --- | --- | --- |
| Docker image `ghcr.io/birdhimself/astroneer-server:latest` | Wine `10.19`, Kron4ek TkG Staging NTsync build | Running `/opt/wine/bin/wine --version` in the `linux/amd64` image returned `wine-10.19.r0.g02295978 ( TkG Staging NTsync )`. The `linux/arm64` image build history shows the same Wine archive and a Box64 installation. [GHCR image](https://github.com/birdhimself/astroneer-docker/pkgs/container/astroneer-server), [Kron4ek Wine 10.19 build](https://github.com/Kron4ek/Wine-Builds/releases/tag/10.19) |
| ASTRONEER Dedicated Server, Steam App `728470` | Game version `1.47.12.0`, public Steam branch build `26592664` | The `build.version` file downloaded from public manifest `7449191566742934384` in Windows depot `728471` reported `1.47.12.0-DS-SHP`. The public branch was updated December 16, 2026, at 17:57 UTC. [SteamDB public branch](https://steamdb.info/app/728470/depots/), [Steam app metadata](https://api.steamcmd.net/v1/info/728470) |

Use the multi-architecture digest `sha256:b5511bd49f528a4b7184d83010337ae606363204e6ef825ff37452dce093fc6e` to inspect the same image. Verification covered running Wine on `amd64`, the build history of the `arm64` image and the public Steam depot version file. Steam clients joined worlds that run this image on K3s with `amd64`. [Live record](https://github.com/astroneer-cluster/astroneeer-cluster/issues/4#issuecomment-7882415744)

Do not rebuild the image with Wine 11.20. It crashes at the start of the Wine prefix on both architectures. The [astro-wine](https://github.com/astroneer-cluster/astro-wine) images use Wine 10.19 and 11.19.

## 1. Prerequisites

- Install [Docker Engine and the Compose plugin](https://docs.docker.com/compose/install/linux/) on the host and check with `docker compose version`. The host must be able to reach the image registry and Steam.
- Direct Internet access requires a reachable public IPv4 address and game UDP port. If the host is behind a router, forward the UDP port to its LAN address. [System Era self-hosting guide](https://astroneer.space/dedicatedserver/)
- Steam and PS4 clients can join self-hosted servers. The community wiki also lists the Epic Games edition as compatible with self-hosting. Xbox and Microsoft Store/Game Pass PC clients need an official partner server that supports the platform. The Nintendo Switch edition lacks dedicated server support. [System Era dedicated server FAQ](https://astroneer.space/dedicatedserver/), [Official partners](https://blog.astroneer.space/p/astroneer-dedicated-server-providers-and-details/), [Multiplayer wiki](https://astroneer.wiki.gg/wiki/Multiplayer)

## 2. Create the first server

Use a Linux shell at the [orchestrator workspace](https://github.com/astroneer-cluster/orchestrator) root with Python 3. The [installation home](../SPEC.md#installation-home) follows `--home PATH`, then a nonblank `ASTRONEER_HOME`, then `~/.astroneer`. The examples set `astro_home` explicitly. Set it to your chosen absolute path. Keep the operator's installation home private.

### Prepare a shared build

Set `astro_home` and `build_root` first. If you already have a complete version directory, skip the download. Otherwise use the pinned image to install the Windows dedicated server into a new staging directory. Record the version in `build.version`. Keep the build separate from worlds and check that `Astro/Saved` is empty before publishing it for use.

```bash
astro_home="$HOME/.astroneer"
build_root="$astro_home/installs/dedicated-server"
game_image=ghcr.io/birdhimself/astroneer-server@sha256:b5511bd49f528a4b7184d83010337ae606363204e6ef825ff37452dce093fc6e
(
  set -eu
  umask 077
  mkdir -p "$build_root"
  stage=$(mktemp -d "$build_root/.staging.XXXXXXXX")
  docker run --rm --entrypoint /bin/bash \
    --mount "type=bind,source=$stage,target=/astrotux/AstroneerServer" \
    "$game_image" -ec '
      cd /astrotux
      source ./venv/bin/activate
      python3 AstroTuxLauncher.py install
      test -s AstroneerServer/AstroServer.exe
      test -s AstroneerServer/build.version
      mkdir -p AstroneerServer/Astro/Saved
      test -z "$(ls -A AstroneerServer/Astro/Saved)"
      chmod -R a+rX AstroneerServer
    '
  version=$(sed -nE '1s/^([0-9]+(\.[0-9]+)+).*/\1/p' "$stage/build.version")
  test -n "$version"
  test ! -e "$build_root/$version"
  mv -T --no-clobber "$stage" "$build_root/$version"
  test ! -d "$stage"
  printf 'Installed %s\n' "$build_root/$version"
)
```

If installation fails or the version already exists, inspect the staging directory and the existing version before retrying. Keep every active version in place. Check that the selected directory contains a readable `AstroServer.exe`, `build.version` and game files. Choose the version printed above in the next example.

### Create and start a project

```bash
build_dir="$build_root/1.47.12.0"
docker build -t astro-checker:local astro-checker   # not needed with --checker-image
python3 servers/install.py astroneer-main --home "$astro_home" \
  --install-dir "$build_dir" --port 8777
```

The installer creates `servers/astroneer-main/` under the selected home and rejects an existing directory. Choose a unique [server ID](../SPEC.md#request-and-durable-state) and an available port. The default game port is `8777/UDP`. Start the containers and register the project separately. It uses `astro-checker:local` and the pinned game image by default. To skip the checker build, pass `--checker-image ghcr.io/astroneer-cluster/astro-checker:v0.2.0`. `--game-image ghcr.io/astroneer-cluster/astroneer-game-server@sha256:…` selects our image and its Rust launcher. Pass `--rust-launcher` for a local or mirrored copy of it. Any other image must support the paths and the startup command of the default image.

Pass the project ID explicitly with `--project-name` to override any inherited `COMPOSE_PROJECT_NAME`. Use the installed directory name for the ID when working inside a project.

The default `--bind-ip 0.0.0.0` publishes game UDP on all host IPv4 interfaces. Use `--bind-ip 127.0.0.1` for a local-only test. Keep the public route closed until you have configured access. The host bind address and the public IPv4 address advertised to players can differ behind NAT.

```bash
cd "$astro_home/servers/astroneer-main"
docker compose --project-name astroneer-main -f compose.yml -f compose.checker.yml config --quiet
docker compose --project-name astroneer-main -f compose.yml -f compose.checker.yml up -d
docker compose --project-name astroneer-main -f compose.yml -f compose.checker.yml logs -f astroneer
```

The game mounts the shared build read-only at `/astrotux/AstroneerServer` and its own `./saved` read-write at `/astrotux/AstroneerServer/Astro/Saved`. The project starts the launcher directly with `AutoUpdateServer=false`. The generated `launcher.toml` disables [launcher UDP probes](https://github.com/astroneer-cluster/astro-checker/blob/main/docs/external-checks.md#launcher-network-check) by default. On first launch, check for `Engine.ini` and `AstroServerSettings.ini` in `./saved/Config/WindowsServer/`. Press `Ctrl+C` to leave the log view. Verify launcher registration, [checker readiness](https://github.com/astroneer-cluster/astro-checker/blob/main/README.md#running-and-verifying-the-checker) and external client entry separately.

## 3. Set the server name, owner, and public address

Stop both services with `docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml stop`. Edit the following settings in the existing `[/Script/Astro.AstroServerSettings]` section of `./saved/Config/WindowsServer/AstroServerSettings.ini`. Replace the sample names and password with your own values.

```ini
[/Script/Astro.AstroServerSettings]
ServerName=Our Astroneer Server
OwnerName=YourSteamDisplayName
OwnerGuid=0
ServerPassword=YOUR_JOIN_PASSWORD
```

Confirm that `PublicIP` matches the host's public IPv4 address. If the field is empty or contains an invalid public address, the launcher requests the address from an external service. If the lookup fails or your public IP changes, enter the current public IPv4 address in `PublicIP`. [AstroTuxLauncher settings code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L165), [Public IP lookup issue](https://github.com/birdhimself/astroneer-docker/issues/18)

Allow `8777/UDP` through the host firewall and cloud security group. If you use a router, forward external `8777/UDP` to `8777/UDP` at the Docker host's LAN IP. If that port is already in use, [change it in both Engine.ini and Compose](#ports-and-launcher-settings). [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/), [System Era self-hosting guide](https://astroneer.space/dedicatedserver/)

```bash
docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml up -d
docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml ps
docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml port --protocol udp astroneer 8777
```

In the game, open **Dedicated Servers → Add Dedicated Server** and add `PUBLIC_IPV4:8777`. Have the owner connect first with the Steam display name set in `OwnerName`, then confirm that the **Server Admin** menu opens. After the owner receives admin permissions, the server records `OwnerGuid`. [System Era owner settings](https://astroneer.space/dedicatedserver/), [Upstream guide to becoming an admin](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md#making-yourself-admin)

## Add servers on the same host

From the workspace root, install the second project using the same build and a different UDP port. Each project's ID is its directory name, Compose project name and checker ID. Keep the host mapping and the project's [Engine.ini port](#ports-and-launcher-settings) matched.

```bash
python3 servers/install.py astroneer-second --home "$astro_home" \
  --install-dir "$build_dir" --port 8778
cd "$astro_home/servers/astroneer-second"
docker compose --project-name astroneer-second -f compose.yml -f compose.checker.yml config --quiet
docker compose --project-name astroneer-second -f compose.yml -f compose.checker.yml up -d
docker compose --project-name astroneer-second -f compose.yml -f compose.checker.yml port --protocol udp astroneer 8778
```

[Configure the second server's owner and access](#3-set-the-server-name-owner-and-public-address) independently. Forward `8778/UDP` when publishing this world. Under each project, `saved/SaveGames/` holds its worlds, `saved/Backup/` holds game-managed copies, `checker-data/` holds its operation database and `run/` holds its checker socket. Use a separate home under `~/.astroneer/tests/` and distinct project IDs and endpoints for disposable tests. The [K3s installer](../../scripts/k3s/README.md#initialize-the-installation-home) stages deployment files under `cluster/` in the selected home.

### Ports and launcher settings

| File and setting | Behavior |
| --- | --- |
| `Port` in the `[URL]` section of `saved/Config/WindowsServer/Engine.ini` | UDP port of the game, also used for the registration. The earlier image defaults to `7777`, ours to `8777`. Our Compose installer writes the port you chose. |
| `net.AllowEncryption` in `[SystemSettings]` of the same file | Encryption of game connections, `True` by default. Keep it. |
| `launcher.toml` in the project | Mounted read-only at `/config/launcher.toml`. The launcher of the earlier image works on a copy that it can rewrite. Our Rust launcher reads the file directly and does not change it. |
| `AutoUpdateServer` and `AstroServerPath` | Keep `false` and `AstroneerServer`, so that the game uses the selected read-only build. |
| `CheckNetwork` and `OverwritePublicIP` | `false` in the template. Check the public address and a join from outside yourself. |

To change the port, stop the server, edit `Port`, use the same number on both sides of the port mapping in `compose.yml` and update the firewall and the port forwarding. Edit `launcher.toml` only while the server is stopped.

### Optional local router registration

After both containers exist in each project, create a private `registry/compose-projects.json` under the installation home or add entries to the existing `projects` list. Replace the sample directories with canonical absolute paths. Keep credentials out of the registry.

```json
{
  "projects": [
    {"server_id": "astroneer-main", "directory": "/home/operator/.astroneer/servers/astroneer-main"},
    {"server_id": "astroneer-second", "directory": "/home/operator/.astroneer/servers/astroneer-second"}
  ]
}
```

```bash
export ROUTER_COMPOSE_REGISTRY_FILE="$astro_home/registry/compose-projects.json"
astro-router compose-runtime astroneer-main status
astro-router compose-runtime astroneer-second status
```

The [local adapter](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md#local-compose-runtime) can start or stop the installed containers. Check world readiness over the project's Unix socket after a start.

## Operations commands

Run these commands in the selected project. Include both Compose files when changing the project so the checker shares the current game's network namespace.

| Task | Command or procedure |
| --- | --- |
| Check containers | `docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml ps` |
| Check local readiness | `curl --unix-socket run/checker.sock http://localhost/status` |
| View recent logs | `docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml logs --tail=100 astroneer` |
| Open the launcher console | `docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml attach astroneer` |
| Save from the console | Run `savegame save` and confirm the save completes. |
| Detach from the console | Press `Ctrl+P`, then `Ctrl+Q`. Pressing `Ctrl+C` while attached requests a server shutdown. |
| Stop both services | `docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml stop` |
| Start or apply project changes | `docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml up -d` |

Compose sends `SIGINT` to the game service and allows two minutes for the launcher's graceful shutdown. Check the logs for a clean exit before copying data. After restarting, confirm that the most recent saved change is present in the expected world. [Launcher shutdown handler](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L511-L513)

## Import and back up saves

- **Import a world.** Stop both services and copy a save named in the form `BaseName$2026.12.19-20.00.00.savegame` to `./saved/SaveGames/`. Set `ActiveSaveFileDescriptiveName` to the portion of the filename before `$`, then restart both services. [System Era save file guide](https://astroneer.space/dedicatedserver/)
- **Back up.** Save from the launcher console, confirm completion and detach. Stop both services and archive the full `saved/` tree together with the project files. These private archives can contain join and RCON passwords. Keep a recovery copy off the host.

```bash
(
  set -eu
  umask 077
  backup_dir="../../backups/$(basename "$PWD")"
  docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml stop
  mkdir -p "$backup_dir"
  archive=$(mktemp "$backup_dir/project.XXXXXXXX.tar.gz")
  tar -czf "$archive" compose.yml compose.checker.yml launcher.toml saved
  tar -tzf "$archive" >/dev/null
  printf 'Backup %s\n' "$archive"
)
```

- **Restore.** While stopped, extract the chosen archive into a private staging directory. Verify its identity, build path and permissions. Set aside the current files before replacing them with the recovered project files and `saved/`. Keep checker history separate from the world archive. Recreate both containers and verify the active save, player progress, owner permissions and published endpoint.

## Migrate an existing project

1. Record the original Compose project name and the checker's `server_id` from `curl --unix-socket run/checker.sock http://localhost/status` separately. These IDs can differ on older installations. Record the game build, bind address, UDP port, public address, active world and owner. Quiesce management actions, save and stop both old services. Preserve their configuration, complete `saved/` tree and stopped `checker-data/` directory under `backups/<id>/`. Keep the old project available for rollback.
2. Generate a fresh destination using the matching shared build and endpoint. While stopped, replace its starter `saved/` with a copy of the original tree, preserving permissions. Confirm `Engine.ini`, `AstroServerSettings.ini`, save names and game-managed backups. Carry over deliberate launcher settings while keeping automatic updates disabled. Leave `run/` empty. Copy the stopped `checker-data/` only if the original checker's `server_id` matches the destination ID. If it differs or cannot be confirmed, retain the old database in the migration archive and start a fresh operation history.
3. Verify the rendered project, port and both game mounts. Retire old containers that would conflict with the new project name or endpoint while retaining their files. Start the destination and check the checker ID, active world, saved progress, access settings, PlayFab registration and actual Steam join. Update the optional registry with the new canonical directory and check router status. Verify the other world remains available before moving it.
4. To roll back, stop the destination, preserve any newer saves separately and release its project name and binding. Restore the prior registry entry and restart the original project using its matching configuration and data. Verify the same world and endpoint before resuming management.

## Update one server at a time

[Stage the next build](#prepare-a-shared-build) in a separate version directory while current servers run. Schedule downtime only for the project being upgraded. Save, stop and [back up](#import-and-back-up-saves) that project. Change the shared build source in its `compose.yml`, keeping the nested `saved/` mount. Check the rendered paths and recreate both services.

```bash
docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml config --quiet
docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml up -d --force-recreate
```

Confirm the expected game build, checker status, saved world and client compatibility. Leave other projects pinned to their existing build until their own maintenance windows. For rollback, stop the upgraded project and restore the previous configuration and compatible pre-upgrade data from its archive. Retain each version until every project using it has moved and its rollback window has closed.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The container is running but the server doesn't appear | Check the selected build, launcher logs and PlayFab registration. Confirm that `PublicIP` matches the actual public IPv4 address and that the game versions match. |
| External clients can't connect | Run `docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml port --protocol udp astroneer 8777` to check the mapping, using the port configured in that server's `Engine.ini`. Check the host firewall, cloud security group, and router forwarding, then try joining from an external network. Carrier-grade NAT (CGNAT) can block direct inbound connections even if the router forwards the port. |
| External clients can connect but clients behind the same router can't | Check whether the router supports NAT loopback. [Upstream LAN connection issue](https://github.com/birdhimself/astroneer-docker/issues/20) |
| Settings revert or changes have no effect | Confirm that you edited the INI file with the server stopped. Review the [settings that the launcher manages](../../manual/en/settings.md#settings-you-should-not-change). |
| The container can't write to `saved` | Check that the nested mount is writable and its files belong to the intended server. |
| Progress stalls on the first mission | If starting a new world is an option, back up the existing world and create a session in **Server Admin → Manage Game Session → Start a New Game**. [Upstream workaround](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md#if-you-cant-progress-past-the-first-mission) |

For property names and defaults, see [server settings](../../manual/en/settings.md). For external UDP checks, see [local readiness and external reachability](https://github.com/astroneer-cluster/astro-checker/blob/main/docs/external-checks.md).

For several servers on the public port `8777/UDP`, see [server addresses](../design/server-addresses.md).
