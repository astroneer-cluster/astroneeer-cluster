# Install and operate an ASTRONEER dedicated server

Run the ASTRONEER dedicated server on a Linux host with Docker Compose and `birdhimself/astroneer-docker`. The image uses Wine and a modified version of AstroTuxLauncher. At container startup, the launcher downloads or updates the Windows dedicated server from Steam (App ID `728470`) and starts it. The `latest` image supports `linux/amd64` and `linux/arm64` and enables connection encryption by default. [Image README](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md), [Startup script](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/entrypoint.sh), [AstroTuxLauncher installation code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py)

## Verified runtime and server versions

Versions were checked on December 19, 2026. The Docker image's Wine runtime and the dedicated server distributed through Steam update independently.

| Component | Verified version | Evidence |
| --- | --- | --- |
| Docker image `ghcr.io/birdhimself/astroneer-server:latest` | Wine `10.19`, Kron4ek TkG Staging NTsync build | Running `/opt/wine/bin/wine --version` in the `linux/amd64` image returned `wine-10.19.r0.g02295978 ( TkG Staging NTsync )`. The `linux/arm64` image build history shows the same Wine archive and a Box64 installation. [GHCR image](https://github.com/birdhimself/astroneer-docker/pkgs/container/astroneer-server), [Kron4ek Wine 10.19 build](https://github.com/Kron4ek/Wine-Builds/releases/tag/10.19) |
| Upstream Dockerfile base `ghcr.io/birdhimself/base-wine:latest` | Wine `11.20`, Kron4ek TkG Staging NTsync build | This is the candidate base for a rebuild of the current Dockerfile. The `linux/amd64` base image reported `wine-11.20.r0.g711f5be0 ( TkG Staging NTsync )`. [Upstream Dockerfile](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/Dockerfile), [Base image](https://github.com/birdhimself/container-base-images/pkgs/container/base-wine) |
| WineHQ stable release | `11.0` | Released January 13, 2026. [WineHQ stable release announcement](https://www.winehq.org/news/2026011301) |
| Latest WineHQ development release | `12.0-rc3` | Release candidate published December 18, 2026. The image uses Wine `10.19`, a development release from November 14, 2025. [WineHQ 12.0-rc3 announcement](https://www.winehq.org/news/2026121801), [WineHQ 10.19 announcement](https://www.winehq.org/news/37) |
| ASTRONEER Dedicated Server, Steam App `728470` | Game version `1.47.12.0`, public Steam branch build `26592664` | The `build.version` file downloaded from public manifest `7449191566742934384` in Windows depot `728471` reported `1.47.12.0-DS-SHP`. The public branch was updated December 16, 2026, at 17:57 UTC. [SteamDB public branch](https://steamdb.info/app/728470/depots/), [Steam app metadata](https://api.steamcmd.net/v1/info/728470) |

Use the multi-architecture digest `sha256:b5511bd49f528a4b7184d83010337ae606363204e6ef825ff37452dce093fc6e` to inspect the same image. Verification covered running Wine on `amd64`, inspecting the `arm64` image build history, and reading the public Steam depot version file. Game client compatibility still requires testing.

The upstream Dockerfile was rebuilt on `amd64` using the vendor's Wine `11.20` base-image digest and the AstroTuxLauncher commit from the published image (`b9529fd`). The rebuild succeeded and ran Wine `11.20`. Compatibility tests for dedicated server `1.47.12.0` still need to cover startup, world loading, and a client joining the game.

## 1. Prerequisites

- Install [Docker Engine and the Compose plugin](https://docs.docker.com/compose/install/linux/) on the host and check with `docker compose version`. The host must be able to reach the image registry and Steam.
- Direct Internet access requires a reachable public IPv4 address and game UDP port. If the host is behind a router, forward the UDP port to its LAN address. [System Era self-hosting guide](https://astroneer.space/dedicatedserver/)
- Steam and PS4 clients can join self-hosted servers. The community wiki also lists the Epic Games edition as compatible with self-hosting. Xbox and Microsoft Store/Game Pass PC clients need an official partner server that supports the platform. The Nintendo Switch edition lacks dedicated server support. [System Era dedicated server FAQ](https://astroneer.space/dedicatedserver/), [Official partners](https://blog.astroneer.space/p/astroneer-dedicated-server-providers-and-details/), [Multiplayer wiki](https://astroneer.wiki.gg/wiki/Multiplayer)

## 2. Create the first server

From the workspace root, copy the [Compose template](../../servers/_template/compose.yml) and [Engine.ini](../../servers/_template/saved/Config/WindowsServer/Engine.ini) from `servers/_template` to `servers/astroneer-main`. Both files use the official default of `8777/UDP`. To move an existing server to this port, follow the [port change procedure](server-properties.md#engineini). [System Era port configuration](https://astroneer.space/dedicatedserver/)

```bash
mkdir servers/astroneer-main &&
  cp -R servers/_template/. servers/astroneer-main/
```

The server keeps its configuration and saves in `servers/astroneer-main/saved`, which persists when you replace the container. You can also use `docker.io/whalybird/astroneer-server:latest` from Docker Hub. The `experimental` tag is for testing. [Image README](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md), [Docker bind mounts](https://docs.docker.com/engine/storage/bind-mounts/)

```bash
cd servers/astroneer-main
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose logs -f astroneer
```

On first launch, the server downloads its files, fills in missing settings in `Engine.ini`, and creates `AstroServerSettings.ini` under `./saved/Config/WindowsServer/`. A log entry of `Dedicated Server ready!` means registration is complete. Press `Ctrl+C` to exit the log view while the container continues running in the background. [AstroTuxLauncher server startup code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py), [Docker Compose logs](https://docs.docker.com/reference/cli/docker/compose/logs/)

## 3. Set the server name, owner, and public address

Stop the server with `docker compose stop astroneer`. Edit the following settings in the existing `[/Script/Astro.AstroServerSettings]` section of `./saved/Config/WindowsServer/AstroServerSettings.ini`. Replace the sample names and password with your own values.

```ini
[/Script/Astro.AstroServerSettings]
ServerName=Our Astroneer Server
OwnerName=YourSteamDisplayName
OwnerGuid=0
ServerPassword=YOUR_JOIN_PASSWORD
```

Confirm that `PublicIP` matches the host's public IPv4 address. If the field is empty or contains an invalid public address, the launcher requests the address from an external service. If the lookup fails or your public IP changes, enter the current public IPv4 address in `PublicIP`. [AstroTuxLauncher settings code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L165), [Public IP lookup issue](https://github.com/birdhimself/astroneer-docker/issues/18)

Allow `8777/UDP` through the host firewall and cloud security group. If you use a router, forward external `8777/UDP` to `8777/UDP` at the Docker host's LAN IP. If that port is already in use, [change it in both Engine.ini and Compose](server-properties.md#engineini). [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/), [System Era self-hosting guide](https://astroneer.space/dedicatedserver/)

```bash
docker compose up -d
docker compose ps
docker compose port --protocol udp astroneer 8777
```

In the game, open **Dedicated Servers → Add Dedicated Server** and add `PUBLIC_IPV4:8777`. Have the owner connect first with the Steam display name set in `OwnerName`, then confirm that the **Server Admin** menu opens. After the owner receives admin permissions, the server records `OwnerGuid`. [System Era owner settings](https://astroneer.space/dedicatedserver/), [Upstream guide to becoming an admin](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md#making-yourself-admin)

## Add servers on the same host

Create a separate `servers/<server-name>` directory for each server. Compose uses the directory name as the project name by default. Choose a name that's unique among your Compose projects. Each project keeps its settings and worlds in the `saved` directory under its own project directory. [Docker Compose project names](https://docs.docker.com/compose/how-tos/project-name/), [Docker bind mounts](https://docs.docker.com/engine/storage/bind-mounts/)

| Server directory | Example public address | Save directory |
| --- | --- | --- |
| `servers/astroneer-main` | `PUBLIC_IPV4:8777` | `servers/astroneer-main/saved` |
| `servers/astroneer-second` | `PUBLIC_IPV4:8778` | `servers/astroneer-second/saved` |

1. From the workspace root, copy the template for the second server.

   ```bash
   mkdir servers/astroneer-second &&
     cp -R servers/_template/. servers/astroneer-second/
   ```

2. Before starting the server, set the port mapping in `servers/astroneer-second/compose.yml` to `"8778:8778/udp"` and set `Port=8778` in the corresponding `saved/Config/WindowsServer/Engine.ini`. For each additional server, choose a port that is available on the host. [Game server port configuration](server-properties.md#engineini)
3. Run the following commands from the workspace root. After the first launch, [set the server name and owner](#3-set-the-server-name-owner-and-public-address). Servers sharing a public IPv4 address use distinct game ports. To publish the second server, allow `8778/UDP` through the firewall and forward it on the router.

   ```bash
   cd servers/astroneer-second
   docker compose config --quiet
   docker compose up -d
   docker compose port --protocol udp astroneer 8778
   ```

## Operations commands

Run these commands from the `servers/<server-name>` directory of the server you want to manage.

| Task | Command or procedure |
| --- | --- |
| Check status | `docker compose ps` |
| View recent logs | `docker compose logs --tail=100 astroneer` |
| Open the launcher console | `docker compose attach astroneer` |
| Save from the console | Run `savegame save` and confirm the save completes. |
| Detach from the console | Press `Ctrl+P`, then `Ctrl+Q`. Pressing `Ctrl+C` while attached requests a server shutdown. |
| Stop the server | `docker compose stop astroneer` |
| Start the server and apply Compose changes | `docker compose up -d` |
| Update the container image | Back up the server, run `docker compose pull`, then run `docker compose up -d`. |

`docker compose pull` downloads the container image. The container checks the Steam game server files at startup. Keep the server and clients on matching game versions. [Startup script](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/entrypoint.sh), [Launcher console commands](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/utils/interface.py#L315), [Docker Compose up](https://docs.docker.com/reference/cli/docker/compose/up/)

## Import and back up saves

- **Use an existing world.** Stop the server and copy a save named in the form `BaseName$2026.12.19-20.00.00.savegame` to `./saved/SaveGames/`. Set `ActiveSaveFileDescriptiveName` to the portion of the actual filename before `$`, then restart the server. [System Era save file guide](https://astroneer.space/dedicatedserver/), [Save path in the image](https://github.com/birdhimself/astroneer-docker/issues/16)
- **Back up.** If the server is running, save from the launcher console. Detach, stop the server, and archive all of `./saved` so you can restore the configuration and saves together. The backup can contain the join password.
- **Restore.** Stop the server, rename the current `saved` directory to keep a copy, and restore the backup's `saved` directory next to `compose.yml`. Start the server with `docker compose up -d` and verify the active world and owner permissions.

```bash
docker compose stop astroneer
mkdir -p backups
tar -czf "backups/astroneer-$(date +%Y%m%d-%H%M%S).tar.gz" saved
docker compose up -d
```

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The container is running but the server doesn't appear | Check the logs for Steam file download and server registration completion. Confirm that `PublicIP` matches the actual public IPv4 address and that the game versions match. |
| External clients can't connect | Run `docker compose port --protocol udp astroneer 8777` to check the mapping, using the port configured in that server's `Engine.ini`. Check the host firewall, cloud security group, and router forwarding, then try joining from an external network. Carrier-grade NAT (CGNAT) can block direct inbound connections even if the router forwards the port. |
| External clients can connect but clients behind the same router can't | Check whether the router supports NAT loopback. [Upstream LAN connection issue](https://github.com/birdhimself/astroneer-docker/issues/20) |
| Settings revert or changes have no effect | Confirm that you edited the INI file with the server stopped. Review [launcher-managed settings and their defaults](server-properties.md). |
| The container can't write to `saved` | Check the mount path and file ownership. See [Compose environment variables](server-properties.md#compose-environment-variables) for the scope of `FORCE_CHOWN`. |
| Progress stalls on the first mission | If starting a new world is an option, back up the existing world and create a session in **Server Admin → Manage Game Session → Start a New Game**. [Upstream workaround](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md#if-you-cant-progress-past-the-first-mission) |

See the [dedicated server settings reference](server-properties.md) for property names, defaults, and file locations. See the [health check research](server-healthcheck.md) for automated status and external UDP checks and the [management architecture](server-management-architecture.md) for the Rust checker and management interface.

See the [shared-port routing and lifecycle review](server-routing-and-lifecycle.md) for the conditions that let multiple servers share public port `8777/UDP` and the rules for starting stopped servers automatically.
