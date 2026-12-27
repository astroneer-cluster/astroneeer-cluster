# Server settings

English · [한국어](../ko/settings.md) · [日本語](../ja/settings.md)

The easiest way to change game settings is the **Server Admin** menu in the game. For settings that are not in the menu, stop the server and edit its settings file. The defaults were checked with dedicated server 1.47.12.0.

## Edit the settings file

Do this on the computer that runs the server, after everybody has left. Replace `factory` with the management ID of the server.

```sh
astroctl stop factory --wait
file=$(sudo find ~/.astroneer/storage /var/lib/rancher/k3s/storage \
  -path '*_saved-factory-0/world/Config/WindowsServer/AstroServerSettings.ini' 2>/dev/null)
echo "$file"             # must show exactly one path
sudo nano "$file"
astroctl start factory --wait --timeout 1500
```

- If you edit the file while the server runs, the game can overwrite it when it stops.
- All settings are in the section `[/Script/Astro.AstroServerSettings]`.
- The file contains the join password and the management password, so do not share it.

## Access

| Setting | Default | Meaning |
| --- | --- | --- |
| `ServerName` | The name you entered | Name in the server list |
| `ServerPassword` | Empty | Password to join. Without one, anybody can join. |
| `MaximumPlayerCount` | `8` | Maximum number of players, up to 8 |
| `OwnerName` | Empty | Steam display name of the person who becomes the owner |
| `OwnerGuid` | Empty | Internal ID of the owner. To choose a new owner, set `OwnerName`, change this value to `0` and let that person join first. Afterwards keep the value that the server wrote. |
| `DenyUnlistedPlayers` | `False` | With `True`, only listed players can join. Check that the owner and your guests are listed before you turn it on. |
| `PlayerProperties` | Empty | ID, name and category of each player. Do not edit it by hand. Use the **Server Admin** menu or [`astroctl admin`](operate.md#add-an-admin). |
| `PlayerActivityTimeout` | `0` | Seconds without activity until a player is disconnected. `0` turns this off. |

## Worlds and saves

| Setting | Default | Meaning |
| --- | --- | --- |
| `ActiveSaveFileDescriptiveName` | `SAVE_1` | Name of the save to load. For the file `MyBase$2026.12.19-20.00.00.savegame`, enter `MyBase`. |
| `bLoadAutoSave` | `True` | Loads the automatic save at the start |
| `AutoSaveGameInterval` | `900` | Seconds between automatic saves |
| `BackupSaveGamesInterval` | `7200` | Seconds between copies that the game makes of its saves. This is separate from [`astroctl backup`](operate.md#back-up-and-restore-a-world). |

An automatic save of a 490 KB world once paused the server for about 0.16 seconds. A longer interval means fewer pauses, but you lose more progress if the server crashes.

## Performance and shutdown

| Setting | Default | Meaning |
| --- | --- | --- |
| `MaxServerFramerate` | `30.000000` | Highest FPS with players. A higher value needs more CPU. |
| `MaxServerIdleFramerate` | `3.000000` | Highest FPS without players |
| `bWaitForPlayersBeforeShutdown`, `bDisableServerTravel` | `False` | Not documented by the developer. Keep the default. |

## Settings you should not change

The installer or the game manages these. If you change them, joining or `astroctl` may stop working.

| Setting | Reason |
| --- | --- |
| `PublicIP`, and `Port` in `Engine.ini` | Address and port that players use, from your Playit tunnel or of your computer. They are written again at every start. |
| `ConsolePort`, `ConsolePassword` | The management services use them to send commands to the game. |
| `ServerGuid` | Unique ID of the server |
| `ServerAdvertisedName`, `HeartbeatInterval`, `VerbosePlayerProperties` | Used for registration and management |

Sources: [System Era dedicated server guide](https://astroneer.space/dedicatedserver/), [AstroTuxLauncher defaults](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138)
