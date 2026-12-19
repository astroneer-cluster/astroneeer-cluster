# Rust astro-router Development Plan

`astro-router` runs continuously. It manages startup, shutdown, and recovery for registered Astroneer servers and queries each server's Rust `checker` for game readiness. UDP routing forwards game traffic to multiple servers by destination `IP:port`. With a public IPv4 address per server, each server can use `8777/UDP`. With one shared address, use distinct public ports such as `8777` and `8778`. See [routing and automatic startup validation](server-routing-and-lifecycle.md).

The first release includes **starting stopped servers on authenticated requests, recovering servers that should be running, and determining readiness through the checker**. The next stage adds a UDP relay and tests two servers on the same port. Enable **startup on game connection** after verifying whether a real client sends UDP to a server that has yet to register.

Starting with single-node K3s, deployment uses the Kubernetes API, per-server StatefulSets and PVCs, and Service DNS. The Compose adapter supports local integration testing and existing instances. See the [multi-node Kubernetes design](kubernetes-multinode.md) for placement of `astro-api` and controller replicas, UDP recovery, and volume reattachment.

## Architecture and code ownership

```mermaid
flowchart LR
    OP["Operator or management UI"]
    CL["Astroneer client"]
    API["Kubernetes API"]
    subgraph ROUTER["astro-router namespace"]
        ADMIN_API["astro-api Pod<br/>User authentication and per-server API"]
        CTRL["astro-router control Pod<br/>Server state and startup operations"]
        RELAY["astro-router relay<br/>UDP forwarding by destination IP and port"]
    end
    subgraph GAMEPOD["astro-servers namespace · per-server Pod"]
        CHK["checker"]
        GAME["Astroneer dedicated server"]
    end
    OP -->|"HTTPS"| ADMIN_API
    ADMIN_API -->|"/api/{server}/…"| CHK
    ADMIN_API -->|"Start and stop"| CTRL
    CTRL -->|"Internal /status"| CHK
    CTRL -->|"Scale registered StatefulSets"| API
    CHK -->|"Shared loopback RCON"| GAME
    CL -->|"Public UDP"| RELAY
    RELAY -->|"Internal UDP"| GAME
    RELAY -->|"Status checks and start requests"| CTRL
```

| Path | Responsibility |
| --- | --- |
| `astro-router/src/config.rs` | Registers server IDs, StatefulSet names, internal checker and game Services, public listener addresses, and startup policies. Compose mode uses project paths and checker sockets. Rejects duplicate IDs and public `IP:port` combinations at startup. |
| `astro-router/src/kubernetes.rs`, `compose.rs` | Looks up registered StatefulSets and Pods in Kubernetes and uses the `scale` subresource to switch between `0` and `1` replicas. For compatibility with existing Compose setups, runs time-limited commands only in registered projects. |
| `astro-router/src/checker.rs` | Queries the internal health API or `GET /status` on `checker.sock). Adds `GET /players` for idle shutdown. Verifies the server ID and response timestamp. |
| `astro-router/src/lifecycle.rs`, `state.rs` | Manages per-server state transitions, operation deduplication, recovery delays, and stopped and maintenance states. Single-process mode may use its own SQLite database. For multi-node deployments, store desired states and operator intent in the Kubernetes API. Use a shared store for operation history when running multiple controller replicas. |
| `astro-router/src/api.rs` | Uses Axum to provide the internal control API called by `astro-api`. Uses a Unix socket in Compose mode. Provides operation status by request and adds SSE during management UI integration. |
| `astro-router/src/relay.rs` | Forwards traffic with `tokio::net::UdpSocket`. Run the public UDP relay process without Docker permissions. |
| `astro-api/` | Rust crate that provides the external HTTPS management API. Validates sessions or tokens and per-server permissions, then routes `/api/{server}/…` requests to the internal checker or router control API. |
| `servers/_template/`, `docs/` | Use the existing direct publishing configuration for the first release. Add internal endpoints and run examples only for servers using a relay. |

Set up `astro-router/` and `astro-api/` as Rust crates alongside `astro-checker/`. In Kubernetes, run `astro-api`, router control, and router relay in separate Pods in the `astro-router` namespace. Authenticate users at the `astro-api` HTTPS entry point and reach checkers only through internal Services. Let the control process scale registered StatefulSets and run the public UDP relay under a separate account. In Compose, use host services and Unix sockets.

## Control API and decision rules

| API | Behavior |
| --- | --- |
| `GET /servers` · `GET /servers/{id}` | Return registered servers and their policies, Kubernetes or Compose runtime state, the latest checker result, current operations, and failure reasons. |
| `POST /servers/{id}/start` · `POST /servers/{id}/stop` | Return `202` and an operation ID for a new request. Return the existing ID for a matching operation already in progress on the same server, and return a conflict for the opposite operation. Once the server reaches the desired state, skip issuing another start or stop command. |
| `GET /operations/{id}` | Return `queued`, `running`, `succeeded`, `failed`, or `interrupted` and the reason for the result. After service restart, reconcile pending operations against the actual Pod or container and checker state. |

- **Policy and actual state.** `always_on` recovers after a failure, and `on_demand` waits for a start request. Persist an operator's explicit stop or maintenance intent across service restarts. Require an explicit action to clear maintenance mode, independent of the API's `start` request.
- **Startup and recovery.** In Kubernetes, inspect the StatefulSet and Pod and scale servers that should be running to `1` replica. In Compose mode, check `docker compose ps` and start the game and checker together if needed. Wait if the platform is already rescheduling or restarting a Pod. If the game is running and only the checker is unreachable, check the checker first. Increase delays after repeated failures and surface the failure once the attempt limit is reached.
- **Startup completion.** Require `/status` to report the same server ID and a fresh check from after the current game's startup. Verify `local.state=ready`, `udp_bound=true`, `rcon_responded=true`, and a nonempty `world.name`. Show PlayFab registration and external world connectivity separately. A temporary `200` from `/readyz` is insufficient to complete the operation.
- **Permissions.** Verify users and per-server operating permissions in `astro-api`. In Compose mode, use Unix socket access permissions to identify operators. The API uses registered server IDs. Allow the relay to read status and request startup only for designated server IDs. The existing checker handles RCON access and game commands.

## Implementation order and acceptance criteria

| Stage | Work | Acceptance criteria |
| --- | --- | --- |
| **1. Server registration and status** | Set up the crate, configuration validation, Kubernetes and checker query adapters, and the `astro-api` read API. | Distinguish the state and check timestamps for two StatefulSets. Keep checker connection failures and stale check results distinct from a stopped server. |
| **2. Start, stop, and automatic recovery** | Add operation persistence, per-server serialization, startup deadlines, retry limits, operator stop and maintenance modes, and a single-node K3s example. | Two concurrent start requests share one operation and bring up one Pod that contains the game and checker. Show `ready` only after a fresh check. An intentional stop survives router restart. Game and checker failures are distinguishable. **This is in scope for the first release.** |
| **3. UDP forwarding on the same port** | Map each public listener socket to an internal backend in `relay` mode. Forward traffic in both directions, tracking client addresses and ports separately per server. Limit session count and idle time. | Verify `IP A:8777 → A` and `IP B:8777 → B` with two mock backends. Replies must come from the original destination address and port. Confirm that two real Steam clients enter the correct worlds and both PlayFab registrations remain active. |
| **4. Startup on game connection** | Watch for the first packet a client sends to a stopped or unregistered server. Enable startup optionally in environments where the packet arrives. Rate-limit requests by source and server, and discard packets during startup so the client connects on retry. | Repeated packets trigger one startup. The router skips servers in maintenance or at their startup limit. A Steam client enters the actual world after startup. Where the first packet never arrives, use the management API to start the server. |
| **5. Idle shutdown** | Count only time covered by consecutive fresh `/players` responses with empty arrays. Control admission just before shutdown and recheck players and administrative operations. | Cancel shutdown if a query fails, a player joins, or an operation is in progress. Verify saving, graceful shutdown, and preservation of world progress after restart on a real server before enabling the feature per server. |

Integrate stages 1 and 2 first. Mock UDP tests for stage 3 can run alongside module development. Before deploying a public relay, verify that the **launcher's startup UDP check** succeeds through it. If blocking packets before `ready` causes the port check and startup to wait on each other, keep direct publishing in place and test the forwarding path for probe packets and the actual connection policy. See [launcher network checks and remaining tests](server-routing-and-lifecycle.md#startup-on-connect-and-idle-shutdown).

## Verification

- **Rust unit tests.** Verify configuration conflicts, stale checker responses, startup deadlines, duplicate operations, and policy-driven recovery and shutdown transitions. Pass `cargo fmt --check`, `cargo test --locked`, and `cargo clippy --all-targets --locked -- -D warnings`.
- **Docker integration tests.** Run mock UDP and RCON servers and the existing checker in two Compose projects. Reproduce a stopped game, a stopped checker, an RCON-only failure, both services stopped, and a router restart. Stopping or recovering one server must leave the other server's sockets and routes working.
- **Multi-node Kubernetes integration tests.** Verify volume migration, node failures affecting `astro-api` and the control leader, UDP reconnection, restore from off-cluster backups, and namespace permissions. See the [multi-node failover checklist](kubernetes-multinode.md#failover-verification-checklist).
- **Live server tests.** With the current dedicated server and image, record timestamps for startup, world load, PlayFab registration, and external game connection. Testing the same public port requires two distinct public IPv4 addresses. Verify whether the first UDP packet arrives before registration, whether the client connects on retry, and whether the save restores after idle shutdown.
