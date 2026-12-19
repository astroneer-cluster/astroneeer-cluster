# ASTRONEER dedicated server health check research

As of December 19, 2026, the research found **no public specification for querying a running ASTRONEER dedicated server over UDP for status, version, or player count**. The official documentation describes the UDP port used to join a game. The status checks in the public launcher source use PlayFab registration lookups over HTTPS and the server's internal TCP management console. This project's first server uses `8777/UDP`, and the second-server example uses `8778/UDP`. [System Era dedicated server guide](https://astroneer.space/dedicatedserver/), [Launcher PlayFab code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/playfab.py#L84), [Launcher RCON code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L20), [Installation guide](dedicated-server.md)

## Run the Rust checker

[Install the project](dedicated-server.md#create-and-start-a-project) from the orchestrator checkout. Build or supply the checker image there, then run these commands from the server's installed directory. The example uses the default installation home.

```bash
cd "$HOME/.astroneer/servers/astroneer-main"
docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml up -d
docker compose --project-name "$(basename "$PWD")" -f compose.yml -f compose.checker.yml ps
```

The checker connects to RCON through the game container's loopback interface. The installer records the installing user's UID and GID in `compose.checker.yml`. That user needs permission to read that server's INI files and write to `run` and `checker-data`. The `checker-data/operations.sqlite3` database stores records of accepted management commands and their results. When operating both services, pass both Compose files to `logs`, `stop`, and `up` as well. The default `CHECKER_STARTUP_GRACE_SECS` is 300 seconds.

The game can remove `ConsolePort` when it rewrites the INI file at startup. The checker falls back to `1234/TCP` in this case. If you configured the game server to listen on a custom RCON port, set `CHECKER_RCON_PORT` in the checker service environment in `compose.checker.yml` and recreate the checker.

```bash
curl --unix-socket run/checker.sock http://localhost/status
curl --unix-socket run/checker.sock http://localhost/players
curl --unix-socket run/checker.sock http://localhost/saves
curl --unix-socket run/checker.sock http://localhost/readyz
curl -N --unix-socket run/checker.sock http://localhost/events
```

The checker reports local readiness and external connectivity separately at `/status`. The `/readyz` endpoint returns HTTP `200` when local status is `ready`. The `/players` and `/saves` endpoints return `503` when the corresponding query has no valid response. The `/events` endpoint sends an initial `snapshot` followed by changes to status, lists, and operations. Query full statistics at `/rcon/statistics` and player history at `/rcon/players`. See the [RCON API](rcon-reference.md#checker-rcon-api) for management request bodies and operation results.

The checker was tested on a running `1.47.12.0` dedicated server with no published external ports. The test verified UDP binding detection, RCON queries, the Unix socket API, and SSE. It also verified that the checker moved from `starting` to `ready` once it could read the INI files, and that removing the checker's test INI caused it to enter `degraded` after three consecutive failures.

## Communication paths in public sources

| Path | What it can verify | Evidence |
| --- | --- | --- |
| Game port `8777/UDP` or the server's `[URL] Port` in `Engine.ini` | Whether a real client on the same build can connect and enter the world | The official guide describes port and firewall configuration. The research found no public request and response specification for status queries. [System Era dedicated server guide](https://astroneer.space/dedicatedserver/), [How to join a server](https://nodecraft.com/support/games/astroneer/how-to-join-your-astroneer-server) |
| Valve `A2S_INFO` | Server information for games that implement the protocol | Steamworks defines separate game and query ports. Distribution as a Steam app does not establish that ASTRONEER supports A2S. Neither the official dedicated server documentation nor the GameDig support list reviewed provides evidence of support. [Steamworks server API](https://partner.steamgames.com/doc/api/ISteamGameServer#InitGameServer), [GameDig supported games](https://github.com/gamedig/node-gamedig/blob/master/GAMES_LIST.md) |
| AstroTuxLauncher `CheckNetwork` | UDP path and port forwarding before the game server starts | The launcher opens a temporary receiver on the game port to run local and external checks. [Launcher startup sequence](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L461), [Network check implementation](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/utils/net.py#L180) |
| PlayFab `Client/GetCurrentGames` | Server registration and lobby information for a public IP and game port | The launcher looks up the `gameId` with an authenticated HTTPS request. [Launcher registration lookup](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/playfab.py#L84) |
| Astro RCON `DSServerStatistics` | Whether the current dedicated server process answers management commands, along with world information | RCON defaults to `127.0.0.1:1234/TCP` inside the container. The response defines fields such as `build`, `serverName`, `saveGameName`, and `maxInGamePlayers`. [Statistics command](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L227), [Statistics structure](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L326) |

Unreal Engine provides its own handshake for game connections. Epic's general engine documentation leaves public status query compatibility for ASTRONEER builds undetermined. Use the official client on the current build for an end-to-end game port check. [Epic connection handler documentation](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Engine/PacketHandlers/StatelessConnectHandlerComponent?application_version=5.5)

## AstroTuxLauncher UDP checks

The following sequence applies when `CheckNetwork=true` in `launcher.toml`. The installed Compose project defaults to `CheckNetwork=false`. Enable the checks explicitly for a launcher probe test.

1. Before starting the server process, the launcher checks whether the game port is free.
2. For the local check, the launcher sends a random value from the container to `PublicIP:Port` and checks whether a temporary UDP socket receives the same value. If the router lacks NAT loopback support, the check from the same network can fail even if the external check succeeds.
3. For the external check, the launcher opens another temporary UDP receiver on the same game port and calls the community service's `/api/check` over HTTPS. The receiver answers if it receives the expected UDP message from the service. The launcher reads `server.network` from the service response.
4. The launcher starts the dedicated server after the network checks. The later log entry `Dedicated Server ready!` marks the registration of a new PlayFab lobby. [Launcher startup sequence](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L478), [Local and external UDP socket implementation](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/utils/net.py#L180), [PlayFab registration check](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L798)

The temporary receiver's response can verify **the UDP path at installation time**. Periodic checks of a running game server need an independent response from the game. Operators can use the community [Astroneer Server Checker](https://astroservercheck.joejoetv.de/) for a manual cross-check. A request to `/api/check` without a target returned HTTP `400` during research. The successful response schema and the service's criteria for `server.network` remain independently unverified.

The PlayFab lookup indicates whether a server is listed. A router can still block UDP while the server appears in the list. Microsoft's 2023 SDK release notes list `Client/GetCurrentGames` among removed legacy calls, so the launcher's use of it is insufficient to establish support for new integrations. For the first version, use the launcher's existing registration log at startup and local RCON for periodic status checks. [Launcher registration code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L798), [Microsoft PlayFab SDK 2023 release notes](https://learn.microsoft.com/en-us/xbox/playfab/release-notes/2023#230320)

## Checker design

### Rust checker deployment

Run one `astroneer` game service and one Rust `checker` service in each `~/.astroneer/servers/<id>` Compose project. Set `network_mode: "service:astroneer"` on the checker so the containers share a network namespace. The checker can then query the server's RCON endpoint at `127.0.0.1`. Each server gets its own namespace, so both projects can use internal RCON port `1234/TCP`. Publish only each project's game UDP port on the host. [Docker Compose network modes](https://docs.docker.com/compose/how-tos/networking/#change-the-network-mode), [Docker network sharing](https://docs.docker.com/engine/network/#container-networks)

```mermaid
flowchart LR
    Client["External game client"] --> Host["Public IP, firewall, and Docker host"]
    subgraph Main["~/.astroneer/servers/astroneer-main shared network"]
        A["Astroneer"]
        C1["Rust checker"]
        C1 -->|"127.0.0.1:1234/TCP · RCON statistics"| A
        C1 --> H1["Checker container health status"]
    end
    subgraph Second["~/.astroneer/servers/astroneer-second shared network"]
        B["Astroneer"]
        C2["Rust checker"]
        C2 -->|"127.0.0.1:1234/TCP · RCON statistics"| B
        C2 --> H2["Checker container health status"]
    end
    Host -->|"8777/UDP"| A
    Host -->|"8778/UDP"| B
```

- **Read settings.** The checker mounts its server's `./saved/Config/WindowsServer` directory as read-only. The launcher may create settings during startup, so the checker reports `starting` until the files appear and reads the current settings on each check.
- **Check readiness.** The Rust checker verifies that the game UDP port is bound in the shared namespace. It reports `ready` once it also receives a valid `DSServerStatistics` response. The Docker `healthcheck` queries `/readyz` over the checker Unix socket. [Docker health checks](https://docs.docker.com/reference/dockerfile/#healthcheck)
- **Start and redeploy.** Start the checker after the game container starts. Allow it to retry during Wine startup and world initialization. When replacing the game container, recreate the checker in the same Compose project so it joins the new network namespace. [Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/)
- **Check external connectivity.** A checker status of `ready` describes local game server readiness. Test router port forwarding and whether a client can enter the world from an external network, then display those results separately.

See the [management architecture](server-management-architecture.md) for the API, streaming, and access controls when running the web interface.

### Check a running game server from its container

- Inspect the server network namespace for a UDP socket bound to `[URL] Port`. Record Docker's published host port separately. A bound socket can belong to a running process that fails to respond. [Linux UDP socket behavior](https://man7.org/linux/man-pages/man7/udp.7.html), [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)
- Read `ConsolePort` and `ConsolePassword` from the instance's `AstroServerSettings.ini` and run the authenticated read-only `DSServerStatistics` command over the shared loopback interface. Check the statistics response as well as the TCP connection. For example, verify that the JSON object's `build` and `serverName` are nonempty. Check `saveGameName` if the world must be loaded. Zero players is a valid state. [RCON connection and authentication code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L50), [Launcher statistics validation](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L1079)
- RCON sends the password over TCP, so run it over container loopback and keep `1234/TCP` unpublished. Set separate connection and response timeouts. TCP can split JSON across reads, so continue reading until a complete JSON response parses, subject to a total response size limit. Keep passwords and raw configuration out of check logs. [RCON authentication implementation](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L60), [TCP byte stream specification](https://www.rfc-editor.org/rfc/rfc9293.html)
- Use the local readiness result for the Docker `healthcheck`. Measure Wine initialization and registration to choose `start_period`. The installed project uses a 300-second start period, a ten-second interval, a three-second timeout and one retry. Docker marks containers `unhealthy` based on the check. The `restart: unless-stopped` policy applies when the process exits. [Docker health check settings](https://docs.docker.com/reference/dockerfile/#healthcheck), [Docker restart policies](https://docs.docker.com/engine/containers/start-containers-automatically/)

### Check the game UDP path externally

- **Check port forwarding after installation or configuration changes.** Use the AstroTuxLauncher startup check. If you run your own UDP responder during a maintenance window, use it on the same host port and network path only while the game server is stopped and its mapping is free. Restrict access to the external probe IP. Record a success only when the reply matches the request ID. Stop the responder and start the game server when the check is complete.
- **Check the live game port.** Use the official client on a different Internet connection to join the server at `PUBLIC_IPV4:PORT` and enter the world. During troubleshooting, observe inbound and outbound UDP traffic on the game port at the host to verify whether external requests arrive and responses leave. Confirm world entry from the client. [Game client connection procedure](https://nodecraft.com/support/games/astroneer/how-to-join-your-astroneer-server)
- **Monitor a UDP path continuously.** Run your own responder on a separate port that the game does not use and check requests and replies from an external probe. The result shows round-trip connectivity on the test port. Use the previous checks to verify game port `8777/UDP` forwarding and the ASTRONEER server's response.

UDP lacks the connection establishment procedure used by TCP. A successful `connect()` or `sendto()` call does not guarantee a reply from the destination. An `ECONNREFUSED` result can help diagnose an unreachable port, while a timeout can come from filtering, packet loss, or an open socket that sends no reply. A Linux loopback test reproduced a probe timeout when an open socket received a datagram without replying. Require more evidence than a successful `nc -z -u` or `ping` before marking the game server healthy. [RFC 768](https://www.rfc-editor.org/rfc/rfc768), [Linux udp(7)](https://man7.org/linux/man-pages/man7/udp.7.html)

### Per-instance results and verification criteria

Use the same ID for the directory under `~/.astroneer/servers/`, Compose project and checker. Read the internal game port from `Engine.ini`, take the external endpoint from the operator's configured public address and published port, and read RCON settings from the server's `AstroServerSettings.ini`. Key each check result and timestamp by project name, public address, and UDP port to keep results separate for servers that share a public IP. [Operating servers on the same host](dedicated-server.md#add-servers-on-the-same-host)

| Condition | Result to record |
| --- | --- |
| The container is stopped | Local `down` |
| The container is starting and registration or RCON initialization is in progress | Local `starting` |
| The UDP socket is open and the RCON statistics response is valid | Local `ready`. Retain the last external game connection result. |
| Local status is `ready`, but the external client fails to enter the world | External connection `failed`. Keep the local status. |
| No response to a generic UDP datagram | External game status `unknown`. Record the timeout for troubleshooting. |
| An external client enters the world on the target port | External connection `passed`. Record the check time. |
| No external check has been recorded, or the last success is stale | External game status `unknown`. Display stale results with their timestamps. |

After deploying to a live server, first check local status and external connectivity on both instances. During a maintenance window, stop one server and confirm that only that instance's local status changes. Also verify that a forwarding problem leaves the local and external results independent. This research covered public source code and specifications, the community API's response to a request with no target, and UDP behavior on Linux loopback. Joining with a real ASTRONEER client and querying a running game server for status over UDP still require testing.
