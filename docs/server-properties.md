# ASTRONEER dedicated server settings

The paths and defaults below apply to the `birdhimself/astroneer-docker` configuration in the [Docker Compose installation guide](dedicated-server.md). The tables show the values AstroTuxLauncher uses when it creates configuration files. Run the [project commands](dedicated-server.md#operations-commands) from the installed server directory. Start once to generate missing files. Stop both services before editing the INI files and bring them up together after changes. [System Era INI editing guide](https://astroneer.space/dedicatedserver/), [Launcher configuration defaults and generation](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138)

## AstroServerSettings.ini

The file is at `./saved/Config/WindowsServer/AstroServerSettings.ini`. All properties below belong to the `[/Script/Astro.AstroServerSettings]` section. The launcher rewrites this section at startup and fills in defaults for missing properties. Before adding a setting from another source, check that the current launcher reads it. [How the launcher reads and rewrites settings](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L165)

### Connections and access control

| Property | Launcher default | Behavior |
| --- | --- | --- |
| `ServerName` | `Astroneer Dedicated Server` | Display name in the client's server list. |
| `PublicIP` | Detected automatically when empty | Public IPv4 address used for server registration. Set the port in `Engine.ini`. If a valid address is already present but the public IP has changed, update it manually or configure the launcher's `OverwritePublicIP` setting. |
| `ServerPassword` | Empty | Password for joining the server. When empty, players can try to connect without entering a password. |
| `MaximumPlayerCount` | `8` | Maximum number of concurrent players. Set the slot count with this property, up to eight players. |
| `OwnerName` | Empty | Steam display name of the player to register as server owner. |
| `OwnerGuid` | Empty | Unique owner ID. To assign ownership, set it to `0` along with `OwnerName` and have the named player join first. Keep the value the server records after registration. |
| `DenyUnlistedPlayers` | `False` | Applies the allowlist when `True`. Verify access for the owner and invited players before enabling it. |
| `PlayerProperties` | Empty list | Repeated entry that stores each player's GUID, name, and role. The roles are `Unlisted`, `Whitelisted`, `Blacklisted`, `Admin`, and `Owner`. Manage roles in the game's **Server Admin** menu or in the launcher console. For a server on Kubernetes, `astroctl admin SERVER PROFILE --context NAME --apply` makes a Steam account an admin by the number or URL of its profile. The GUID is not the SteamID64 but a hash of it. |
| `PlayerActivityTimeout` | `0` | Idle time in seconds before the server disconnects a player. A value of `0` disables the timeout. |

[System Era owner and public IP guide](https://astroneer.space/dedicatedserver/), [Launcher property definitions](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138), [Player role definitions](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L10), [Player limits](https://www.gameserverkings.com/knowledge-base/astroneer/astroneer-dedicated-server/), [Player inactivity timeout](https://dedicatedgaming.co.uk/news/astroneer-server-settings/)

### Worlds and saves

| Property | Launcher default | Behavior |
| --- | --- | --- |
| `bLoadAutoSave` | `True` | Loads the autosave when the server starts. |
| `ActiveSaveFileDescriptiveName` | `SAVE_1` | Save name of the active world. For a file named `MyBase$2026.12.19-20.00.00.savegame`, enter `MyBase`. |
| `AutoSaveGameInterval` | `900` | Interval between autosaves in seconds. The default is 15 minutes. |
| `BackupSaveGamesInterval` | `7200` | Interval in seconds between backups the game server makes of save files. The default is two hours. Keeping a separate copy of the entire `saved` directory lets you restore the settings as well. |

[System Era save file format](https://astroneer.space/dedicatedserver/), [Launcher save defaults](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138), [Autosave and backup settings](https://dedicatedgaming.co.uk/news/astroneer-server-settings/)

### Performance and shutdown

| Property | Launcher default | Behavior |
| --- | --- | --- |
| `MaxServerFramerate` | `30.000000` | Server frame rate limit. |
| `MaxServerIdleFramerate` | `3.000000` | Server frame rate limit when no players are connected. |
| `bWaitForPlayersBeforeShutdown` | `False` | Flag related to waiting for players during shutdown. Use the default because the official guide leaves the waiting conditions unspecified. |
| `bDisableServerTravel` | `False` | Flag related to map and session transitions. Use the default because the official guide leaves its exact scope unspecified. |

[Launcher performance and shutdown defaults](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138), [Server frame rate settings](https://dedicatedgaming.co.uk/news/astroneer-server-settings/)

### Launcher and internal server settings

| Property | Launcher default | Behavior |
| --- | --- | --- |
| `ServerGuid` | Generated automatically | Unique server ID. When restoring an existing server, keep the value from the backed-up configuration. |
| `ServerAdvertisedName` | Empty | Field associated with the name advertised in the server list. Set the usual display name through `ServerName`. |
| `ConsolePort` | `1234` | Internal TCP port for the management console (RCON) that the launcher uses. Publish only the game UDP port under Compose `ports`. |
| `ConsolePassword` | Generated automatically | Password for RCON authentication. Players join with `ServerPassword`. |
| `VerbosePlayerProperties` | `True` | Controls detailed player information output. The launcher sets it to `True` when it loads an existing INI file. |
| `HeartbeatInterval` | `55` | Interval associated with keepalive signals for server registration. Use the default. |
| `ExitSemaphore` | Unset | Optional launcher configuration field related to shutdown. Use the default because the official guide leaves its exact behavior unspecified. |
| `ShareCode` | Undefined by the launcher | Field found in some default INI examples. The launcher may drop it when rewriting the file because its settings model omits it. |

[Launcher internal settings and rewrites](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138), [RCON network check](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L362), [Nodecraft default INI example](https://nodecraft.com/support/games/astroneer/general-settings-overview)

## Engine.ini

Each server's file is at `~/.astroneer/servers/<id>/saved/Config/WindowsServer/Engine.ini`. The first server created from the template uses `8777/UDP`. [Add servers on the same host](dedicated-server.md#add-servers-on-the-same-host)

| Section and property | Image default | Behavior |
| --- | --- | --- |
| `Port` in `[URL]` | `7777` | UDP port the game server listens on inside the container. The installation guide sets it explicitly to `8777`, the port in the official guide. |
| `net.AllowEncryption` in `[SystemSettings]` | `True` | Server connection encryption. The launcher sets it at startup. Keep the image default. |
| `MaxClientRate` and `MaxInternetClientRate` in `[/Script/OnlineSubsystemUtils.IpNetDriver]` | `1000000` each | Engine limits on client network data rates. The launcher fills in these values. |

[System Era port configuration](https://astroneer.space/dedicatedserver/), [Launcher engine configuration code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L226), [Image startup script](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/entrypoint.sh)

To move a server that used the image defaults to `8777/UDP`, stop the server and set `Port=8777` in the existing `[URL]` section of `Engine.ini`. The launcher uses the same value for registration, so match it in Compose with the selected bind IP, for example `"0.0.0.0:8777:8777/udp"`. Update the firewall, router port forwarding, and the address you enter in the game to use the same port, then run `docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml up -d`. If you need a different port, update the same settings. [Launcher registration code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L765), [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)

## Compose environment variables

The [installed project](dedicated-server.md#create-and-start-a-project) bypasses the image entrypoint. It mounts the project's `launcher.toml` read-only at `/config/launcher.toml` and copies it to `/astrotux/launcher.toml` on startup so the launcher can rewrite its working copy. Edit the project file while stopped. Leave `AutoUpdateServer=false` and `AstroServerPath="AstroneerServer"` so the game uses the selected read-only version. The template sets `CheckNetwork=false` and `OverwritePublicIP=false`. Verify the public address, PlayFab registration and actual client connectivity separately. The startup command sets an empty `WrapperPath` to `/usr/local/bin/box64` when available.

The following variables apply to legacy projects using the original image entrypoint. That script runs a separate install step at startup and requires a writable installation.

| Variable | Default | Behavior |
| --- | --- | --- |
| `DEBUG` | `false` | Enables verbose launcher logs. |
| `DISABLE_ENCRYPTION` | `false` | This default keeps game connection encryption enabled. |
| `CREATE_LAUNCHER_CONFIG` | `true` | Recreates `/astrotux/launcher.toml` at container startup. The startup script creates the file if it is missing even when the variable is `false`. To persist custom settings after replacing the container, prepare a TOML file, bind-mount it from the host, and leave this variable set to `false`. |
| `FORCE_CHOWN` | `false` | When `true`, the startup script recursively changes ownership of all of `/astrotux` to the container user. This includes host files bind-mounted under that path, such as `./saved`. |

[Upstream Compose file](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/compose.yml), [Image startup script](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/entrypoint.sh), [Launcher TOML defaults](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L123)

## Save pauses and server ticks

A 490 KB world paused outgoing updates for about 155 ms during automatic saves in one trial. Longer `AutoSaveGameInterval` values reduce the frequency of these pauses and increase the progress at risk after a crash. Higher `MaxServerFramerate` settings allow more simulation ticks per second and can increase CPU demand. Compare loaded worlds under the same player activity before changing either setting.
