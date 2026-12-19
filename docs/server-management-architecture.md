# Astroneer Web Management Design

Each server's `checker` container also runs a Rust web server. A single management URL serves browsers. **The HTTP JSON API handles reads and commands. Server-Sent Events (SSE) deliver status and operation results.** The web server uses `axum`, and separate `tokio` tasks in the same process collect game status and execute commands. [Axum SSE](https://docs.rs/axum/latest/axum/response/sse/), [Browser EventSource](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)

The [routing and automatic startup design](server-routing-and-lifecycle.md) covers starting stopped servers automatically, checking readiness through the checker, and routing game traffic on a shared UDP port.

## Deployment Topology

```mermaid
flowchart LR
    Browser["Management browser"] <-->|"HTTPS · JSON API · SSE"| Gateway["Management gateway · Caddy<br/>Authentication · UI · Per-server routing"]
    Player["Game client"]

    subgraph Main["~/.astroneer/servers/astroneer-main"]
        Checker1["Rust checker + Axum"]
        Astro1["Astroneer"]
        Checker1 -->|"Shared loopback · RCON 1234/TCP"| Astro1
    end

    subgraph Second["~/.astroneer/servers/astroneer-second"]
        Checker2["Rust checker + Axum"]
        Astro2["Astroneer"]
        Checker2 -->|"Shared loopback · RCON 1234/TCP"| Astro2
    end

    Gateway <-->|"HTTP · main Unix socket"| Checker1
    Gateway <-->|"HTTP · second Unix socket"| Checker2
    Player -->|"8777/UDP"| Astro1
    Player -->|"8778/UDP"| Astro2
```

- **Game server and checker.** Each instance's `checker` uses `network_mode: "service:astroneer"` as described in the [network design](server-healthcheck.md#rust-checker-deployment). It accesses RCON over shared loopback and mounts its server's INI directory read-only. [Docker Compose network mode](https://docs.docker.com/compose/how-tos/networking/#change-the-network-mode)
- **Checker web server.** Axum serves HTTP exclusively over a Unix domain socket. For example, the checker creates `~/.astroneer/servers/astroneer-main/run/checker.sock` on the host, and the gateway mounts only that `run` directory, read-only. Set directory and socket permissions so the checker and gateway can access only the sockets they need. The Docker health check uses `/readyz` on the same socket. Mounting the parent directory lets the gateway reconnect to the new socket after a checker restart. [Axum UnixListener support](https://docs.rs/axum/latest/axum/serve/trait.Listener.html), [Caddy Unix socket upstreams](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#upstream-addresses)
- **Shared gateway.** Caddy serves the admin UI and handles authentication at one HTTPS address. It routes `/api/v1/servers/astroneer-main/` and `/api/v1/servers/astroneer-second/` to their operator-registered sockets. The server list uses the same registry, so an outage of one checker leaves the other servers manageable. Resolve each server ID to its registered socket path. [Caddy authentication integration](https://caddyserver.com/docs/caddyfile/directives/forward_auth)

## Protocol Selection

| Protocol | Role in this design |
| --- | --- |
| **HTTP JSON + SSE** | Use ordinary HTTP requests for reads and management commands and the browser's `EventSource` for status and operation results. Browser reconnection and individual HTTP responses for commands make this suitable for the first release. |
| **WebSocket** | Consider for bidirectional features where the browser continuously sends input. Saving, kicking players, and updating the allowlist use separate HTTP requests. |
| **gRPC** | Consider when non-browser applications need typed RPCs. Browser clients using gRPC-Web need a translation layer, and the official client uses `grpcwebtext` mode for server streaming. |

[MDN SSE connections and reconnection](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events), [Caddy WebSocket and SSE proxying](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming), [gRPC-Web streaming support](https://github.com/grpc/grpc-web#streaming-support)

## Implementation Components and Deployment Contract

| Component | Responsibility |
| --- | --- |
| `checker` `config` | Read the game UDP port from `Engine.ini` and the RCON port and password from `AstroServerSettings.ini`. Report `starting` and a reason code while configuration files are being created or replaced. |
| `checker` `rcon` | Manage the local TCP connection, authentication, read timeouts, and response parsing. One task serializes reads and writes. |
| `checker` `monitor` | Check the UDP socket and RCON responses periodically and store the latest status. Read the player list through `DSListPlayers` and the saved game list through `DSListGames`. |
| `checker` `operations` | Use a separate SQLite database for each server to track command submissions, execution status, duplicate requests, and audit events. |
| `checker` `http` | Serve the Axum read and operation APIs, SSE, and Docker's `/readyz` on the Unix socket. |
| `admin` Caddy and web UI | Verify login sessions, enforce access controls, serve the server list and UI, and forward API requests to registered sockets. |

[Install each Compose project](dedicated-server.md#create-and-start-a-project) in its own directory. Register the same ID and socket path in the proposed gateway's `servers.toml`. The [local router registry](dedicated-server.md#optional-local-router-registration) maps IDs to project directories for lifecycle operations.

```text
~/.astroneer/
  installs/dedicated-server/<version>/   Shared read-only game build
  servers/astroneer-main/
    compose.yml                         Game and UDP binding
    compose.checker.yml                 Checker
    launcher.toml                       Per-server launcher settings
    saved/Config/WindowsServer/          Game INI files → read-only for checker
    run/checker.sock                    Checker HTTP socket → gateway
    checker-data/operations.sqlite3      Command history → checker only
  servers/astroneer-second/              Same layout, separate 8778/UDP port
```

Generate the management list and Caddy routes from the same `servers.toml` at deployment time. Before applying the gateway configuration, verify that the new Compose project name, socket path, and public game port are unique. In the first release, both `viewer` and `operator` can view registered servers, and only `operator` can change their state. Caddy forwards only the registered servers' public API routes and strips the server-specific prefix. For example, it forwards `/api/v1/servers/astroneer-main/status` to `/status` on the `main` socket. Docker's `/readyz` and SQLite have no gateway routes. [Caddy request rewriting](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#rewrites)

## Web API and Command Processing

| Browser route | Method | Behavior |
| --- | --- | --- |
| `/api/v1/servers` | `GET` | Return registered servers visible to the current user in the admin UI. |
| `/api/v1/servers/{id}/status` | `GET` | Return the last local readiness status measured by the checker, the game build, active world, player count, and check time. The external connectivity check has a separate field. |
| `/api/v1/servers/{id}/players` | `GET` | Return connected players and their identifiers for management. |
| `/api/v1/servers/{id}/saves` | `GET` | Return the saved game list and active world. |
| `/api/v1/servers/{id}/rcon/statistics` | `GET` | Return statistics reported by the game server. |
| `/api/v1/servers/{id}/rcon/players` | `GET` | Return player connection history, including players assigned a category by name. |
| `/api/v1/servers/{id}/rcon/commands` | `GET` | List the RCON reads and management commands the checker provides. |
| `/api/v1/servers/{id}/events` | `GET` | Stream current status, player connection changes, and operation results with SSE. |
| `/api/v1/servers/{id}/actions` | `POST` | Submit a supported command such as saving, kicking a player, or changing the allowlist. Return `202 Accepted` with an operation ID. |
| `/api/v1/servers/{id}/operations/{operation_id}` | `GET` | Return the latest operation result and check time. This route works between SSE connections. |

### Status Model

| Field | Values | Evaluation |
| --- | --- | --- |
| `local.state` | `starting`, `ready`, `degraded` | Use `starting` while generating the initial configuration and starting the server. Use `ready` after a recent check confirms both the UDP binding and an RCON statistics response. Switch to `degraded` when the startup deadline passes or consecutive checks fail. |
| `external.state` | `unknown`, `passed`, `failed` | Use a client test from outside the network. Use `unknown` if it has yet to run or the last result is stale. |
| UI connection state | `connected`, `checker_unreachable` | If the gateway receives no response from the checker, the UI reports `checker_unreachable` and timestamps the last successful response. |

`GET /status` returns the check result with HTTP `200` whenever the checker itself is running, including when the game is starting or unresponsive. Docker's `/readyz` returns `200` when `local.state` is `ready` and `503` otherwise. The management UI displays `local`, `external`, and checker connectivity individually. Start with a 10-second interval between healthy checks and degrade after three consecutive failures. Measure Wine startup and world load times in the deployment environment to set the startup grace period.

```json
{
  "server_id": "astroneer-main",
  "local": {
    "state": "ready",
    "checked_at": "2026-12-19T05:30:00Z",
    "udp_bound": true,
    "rcon_responded": true
  },
  "external": {"state": "unknown", "checked_at": null},
  "build": "1.0.0.0",
  "world": {"name": "SAVE_1", "online_players": 0, "max_players": 8}
}
```

### Status Streaming

Refresh the server list through the status API. Open one `EventSource` for the selected instance on the server detail page. SSE sends a `snapshot` on connection, followed by `status.updated`, `players.changed`, `saves.changed`, and `operation.updated` events. After a list change event, call the corresponding read API again. Count connected players using `inGame` in the `DSListPlayers` response. [AstroTuxLauncher player counting](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L525)

The checker reads the current snapshot when a client subscribes and publishes events when probe results or operation state change. When several changes occur in quick succession or a stream falls behind, the stream may deliver only the latest value. On reconnection, use the read API to refresh the lists and resolve any operation IDs still displayed. The checker sends a keepalive comment every 15 seconds. The gateway is responsible for closing streams when the corresponding sessions expire. [HTML SSE standard](https://html.spec.whatwg.org/multipage/server-sent-events.html), [Tokio watch channel](https://docs.rs/tokio/latest/tokio/sync/watch/)

```text
event: operation.updated
data: {"server_id":"astroneer-main","operation_id":"25f7c4a1-7bc6-4de0-8f0a-d4dd6dbf252a","state":"sent","updated_at":"2026-12-19T05:30:02Z"}

```

### Management Commands and State Transitions

`POST /actions` accepts a command-specific JSON object. Submit game saves, world creation, world loading, player kicks, player category changes, allowlist enforcement, and server shutdown as operations. Return `403` if the caller is neither the verified socket owner nor root, `400` for an invalid body or arguments, and `503` if the game is unready or the queue is full. The initial response includes an operation ID and a relative status URL. [RCON API command table](rcon-reference.md#checker-rcon-api), [HTTP status codes](https://www.rfc-editor.org/rfc/rfc9110.html#name-status-codes)

```http
POST /api/v1/servers/astroneer-main/actions
Content-Type: application/json
Idempotency-Key: 0f4f77cb-ec09-4257-b2e4-b5f3ba837a82

{"type":"save_world"}
```

```json
{
  "operation_id": "25f7c4a1-7bc6-4de0-8f0a-d4dd6dbf252a",
  "state": "queued",
  "status_url": "operations/25f7c4a1-7bc6-4de0-8f0a-d4dd6dbf252a"
}
```

Use the SQLite `operations` table as the work queue for each instance. Each server accepts up to 16 queued operations with a 60-second queue deadline. After authenticating the caller and validating the arguments, check the combination of server ID, caller UID, and `Idempotency-Key` in one transaction. Look for an existing key first and apply the readiness and capacity checks only to new operations. For an identical request, return the existing operation with HTTP `200`. If the same key is reused with a different request, return `409`. Commit each new operation as `queued` along with the caller, validated arguments, and submission time before returning HTTP `202`. Before sending the command, the worker commits `dispatching` and verifies the RCON connection and command target. One task serializes status collection and command dispatch. [SQLite atomic commit](https://www.sqlite.org/atomiccommit.html)

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> dispatching: Worker claims the operation
    queued --> cancelled: Queue deadline passes or checker restarts
    dispatching --> sent: Command sent over RCON
    dispatching --> failed: Connection or target verification fails
    dispatching --> succeeded: Requested state is already in effect
    dispatching --> unknown: Execution cannot be verified
    sent --> succeeded: Follow-up read confirms the result
    sent --> failed: Server explicitly rejects the command
    sent --> unknown: Verification deadline passes or checker restarts
```

Sending a game command and updating SQLite cannot be atomic. If the connection drops or the checker stops during transmission, mark the previous `dispatching` and `sent` operations as `unknown` and suppress retries. Mark `queued` operations as `cancelled` when the checker restarts. `DSSaveGame` does not wait for a save completion response, so `sent` only confirms transmission. If the follow-up save information cannot distinguish manual saves from automatic saves, record the outcome as `unknown`. [AstroTuxLauncher save command](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L260)

## Permissions and Operational Scope

- The current checker authorizes actions by the UID of the process connected to its Linux Unix socket. When an HTTPS gateway is added, it must verify user roles and forward management requests over an authorized local connection. Protect state-changing requests against CSRF when using cookie-based sessions. [Caddy authentication header forwarding](https://caddyserver.com/docs/caddyfile/directives/forward_auth), [OWASP CSRF prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- The browser exposes a fixed set of command types with validated arguments. Only the checker reads the RCON password, which is excluded from API responses. Log the operator, target server, operation ID, and result for each management request. [AstroTuxLauncher RCON commands](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L177)
- The checker manages in-game actions. The first deployment uses host-side Compose commands to start, stop, and restart Docker containers. The checker depends on the game server's network, so starting a stopped game from the web UI requires a separate host management service scoped to the corresponding Compose project. Keep the Docker socket outside the checker container. [Compose service startup order](https://docs.docker.com/compose/how-tos/startup-order/)

## Implementation Order and Verification Criteria

1. **Verify reads against real RCON.** Start one server with the target image. With an existing AstroTuxLauncher client connected, verify that the checker can still query `DSServerStatistics`, `DSListPlayers`, and `DSListGames`. Add command transmission after this test passes.
2. **Display status for each server.** Run two projects that use the same image on `8777/UDP` and `8778/UDP`. Stop one game or disconnect one checker, and verify that only the affected server's local state or connection state changes.
3. **Verify operations and permissions.** Submit concurrent requests with the same key and confirm that only one operation is accepted. Expect `409` for a different body using the same key and `403` for an action submitted by a read-only account. Stop the checker immediately after command transmission and verify it does not execute the same operation again after restart.
4. **Verify stream recovery.** Disconnect and reconnect the SSE stream and confirm that the client recovers the latest status. The operation API must still return results for commands submitted while the stream was offline. Confirm that a connection failure for one server leaves the other server's streams and management operations working.

The [Rust checker read and management command API](rcon-reference.md#checker-rcon-api) includes the SQLite operation queue and SSE. The browser management UI and HTTPS authentication gateway are in the design stage.
