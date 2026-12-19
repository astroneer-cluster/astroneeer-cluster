# Astroneer Shared-Port Routing and Automatic Startup

The **per-server automatic start and stop policies** from `mc-router` can apply to Astroneer. **To expose every game on `8777/UDP`, each concurrently running server needs a distinct destination IP.** The available documentation and launcher source provide no evidence that an Astroneer server can be selected by DNS name alone when multiple names share a public IPv4 address and UDP port. [mc-router backend selection](https://github.com/itzg/mc-router/blob/6db9de729ce9db0da2cfb5676f6bfedaf938964c/server/connector.go#L366-L395), [System Era dedicated server setup](https://blog.astroneer.space/p/astroneer-dedicated-server-details/)

## Selecting a Server on the Same Game Port

| Connection address | Concurrent server routing |
| --- | --- |
| `main.example.com:8777` and `second.example.com:8777` resolve to distinct public IPv4 addresses | Route game traffic by destination IP. Set each server's `PublicIP` to its respective public IP and keep `[URL] Port` in `Engine.ini` at `8777` for both servers. |
| Both domains resolve to the same public IPv4 address and use port `8777` | A general UDP relay has no information to distinguish the domains. There is also no verified public evidence that Astroneer supplies the target hostname in the first game packet. |
| Ports `8777` and `8778` share one public IPv4 address | Select the server by destination port. The [Compose installation guide](dedicated-server.md#add-servers-on-the-same-host) uses this arrangement for two projects. |

Minecraft Java's `mc-router` reads `ServerAddress` from the TCP game handshake to choose a server. UDP IP and port information does not include the DNS name the player entered. AstroTuxLauncher looks up servers in PlayFab by `PublicIP:Engine.ini Port`. On startup it requests deregistration of existing lobbies registered with that same pair. If two servers advertise the same public IP and port, they can conflict both during packet delivery and during launcher registration. [UDP specification](https://datatracker.ietf.org/doc/html/rfc768), [PlayFab lookup code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/playfab.py#L84-L102), [Launcher deregistration code](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L1262-L1293)

When the host has distinct ingress IPs, publish Docker ports on specific addresses. The following example replaces `ports` in each server's Compose file. Set a distinct host bind IP in each server's `.env`. Behind NAT, each public IP must forward to a distinct host bind IP. Set the advertised game `PublicIP` to the public address external clients will use. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)

```yaml
services:
  astroneer:
    ports:
      - target: 8777
        published: "8777"
        protocol: udp
        host_ip: "${ASTRONEER_BIND_IP:?set the host bind IP}"
```

### `nip.io` Names and a Single Public Port

DNS queries returned `192.168.20.37` for both `factory.192.168.20.37.nip.io` and `second.192.168.20.37.nip.io`. With `:8777` appended, both addresses have the same destination. The HTTPS management service `astro-api` can read the request hostname or the `/api/{server}/…` path. The game UDP receiver never receives the name queried through `nip.io`, so the observed Astroneer connection behavior cannot use two names sharing an IP and port as game server selection keys. [nip.io DNS behavior](https://nip.io/), [UDP specification](https://datatracker.ietf.org/doc/html/rfc768), [System Era server connection addresses](https://blog.astroneer.space/p/astroneer-dedicated-server-details/)

To keep the client-facing port at `8777/UDP`, **assign an ingress IP per server**. With a K3s load balancer such as MetalLB assigning distinct ingress IPs, two `LoadBalancer` Services can select the same router Pod and forward traffic to different listener ports. The router chooses the downstream game server by the listener port. The addresses and ports below are design examples. Only DNS resolution was verified for `.37` and `.38`. Reserve two usable addresses on the deployment network. [MetalLB per-Service IP assignment](https://metallb.io/usage/#requesting-specific-ips), [Kubernetes Service port mapping](https://kubernetes.io/docs/concepts/services-networking/service/#defining-a-service)

| Example LAN address | Router Pod listener | Downstream game Service | Game Pod listener |
| --- | --- | --- | --- |
| `factory.192.168.20.37.nip.io:8777` | `18777/UDP` | `factory-game.astro-servers.svc:8777/UDP` | `8777/UDP` |
| `second.192.168.20.38.nip.io:8777` | `18778/UDP` | `second-game.astro-servers.svc:8778/UDP` | `8777/UDP` |

Both game Pods keep `8777` in `Engine.ini`. The internal port `8778` is the `second-game` Service's `port` and maps to the game Pod's `8777` through `targetPort`. AstroTuxLauncher queries PlayFab using `PublicIP:Engine.ini Port`, so the game advertises the port in its own configuration. During deployment, verify that each external `IP:8777` connection address is registered with PlayFab. Successful DNS resolution for private IPs verifies only DNS. Entering the DNS name in the official client and joining the server still needs testing. [AstroTuxLauncher registration flow](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L762-L846)

In a simulated loopback test, the same UDP port on distinct IPs forwarded traffic through different router listener ports to two separate backends. Each client received the correct backend's response from the same IP and port it had contacted.

## Automatic Startup and Recovery Rules

`mc-router` checks Docker state, starts stopped containers, and retries TCP connections until the backend accepts them. It also supports a per-server idle shutdown policy. In the Astroneer setup, a host management service starts Compose projects, and a dedicated Rust checker verifies each server's readiness. [mc-router Docker start and stop code](https://github.com/itzg/mc-router/blob/6db9de729ce9db0da2cfb5676f6bfedaf938964c/server/docker.go#L102-L193), [Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/)

```mermaid
flowchart LR
    Player["Astroneer client"]
    Admin["Management UI or start API"]
    Supervisor["Host management service<br/>Starts registered Compose projects"]
    A["Main game + checker"]
    B["Second game + checker"]

    Player -->|"Public IP A · 8777/UDP"| A
    Player -->|"Public IP B · 8777/UDP"| B
    Admin -->|"Authenticated start request"| Supervisor
    Supervisor -->|"Compose start and stop"| A
    Supervisor -->|"Compose start and stop"| B
    A -->|"checker.sock · UDP binding and RCON response"| Supervisor
    B -->|"checker.sock · UDP binding and RCON response"| Supervisor
```

The host management service runs even when every game container is down. Map each registered server ID to a fixed path and Compose project, and merge concurrent start requests for the same server into a single operation. Run the checker without Docker control privileges. Initially, accept start requests from the authenticated management API or the always-on policy.

| Observed state | Management service behavior |
| --- | --- |
| Intentionally stopped or in maintenance mode | Keep the server stopped. Check the maintenance policy on an explicit start request. |
| A server that should be running is stopped | Start `astroneer` and `checker` together in the registered project and report `starting`. Return the in-flight operation for duplicate requests to the same server. |
| Docker is already `restarting` | Wait for Docker to recover the container and let its existing restart complete. |
| The containers have started and the checker is waiting for readiness | Use a startup deadline that allows for Steam installation or updates, Wine startup, and the first world load. Wait until the deadline before attempting another start. |
| The checker socket is unreachable or the check timestamp is stale | Check the game and checker states in Docker separately. If the game is running, restore the checker connection first. If the game is down and the policy requires it to run, start both services. |
| The checker reports `degraded` after consecutive failures | Report a failure even if Docker says the game is running. Restart only servers configured for automatic restart. Check the startup grace period, failure cause, and recent recovery attempts first, and limit restart frequency and attempts. If only external connections fail, check port forwarding and registration. |
| The latest checker probe succeeds | Mark the server locally ready. Verify PlayFab registration and external client world joins separately. |

The checker's `/readyz` retains the previous `ready` state during the first one or two consecutive failures. To declare startup complete, use the checker's `/status` and require a `local.checked_at` after startup, `local.state=ready`, `local.udp_bound=true`, and `local.rcon_responded=true`. If the first successful response still has an empty `world.name`, wait for the world to load. Queued commands or recent state changes may delay checks, so require a fresh snapshot. [Current checker status evaluation](../../astro-checker/src/monitor.rs), [Docker restart policies](https://docs.docker.com/engine/containers/start-containers-automatically/)

## Startup on Connect and Idle Shutdown

- **Starting on a game connection.** Use a real Steam client to verify whether it sends the first UDP packet using only the registration information for a stopped server. The launcher starts the game process and then waits for a new PlayFab registration. If the client sends no packets without registration, a UDP listener cannot receive a wake-up request. [Launcher server registration flow](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L767-L846)
- **Having the UDP router accept startup requests.** Once tests establish when the first packet arrives, the router can keep exclusive control of the public `IP:port` while the game listens on an internal endpoint. Publishing the same host address from the game container would cause a bind conflict. Combine start requests per target server and rate-limit by source and server. Begin by testing whether client retries can connect once the backend is ready while the router discards datagrams received during startup. Across distinct public endpoints, verify source and response addresses, the launcher's UDP check, and PlayFab registration. Minecraft's waiting message and login persistence use the Java protocol. [mc-router behavior during startup](https://github.com/itzg/mc-router/blob/6db9de729ce9db0da2cfb5676f6bfedaf938964c/README.md#docker-auto-scale-updown), [AstroTuxLauncher startup network check](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L461-L499)
- **Idle shutdown.** Disable this by default. On servers where it is enabled, count idle time only while successive fresh checker `GET /players` responses return an empty array. Reset the timer when a query fails or a new start request arrives. Recheck players and in-flight management commands immediately before stopping. The router must be able to pause new incoming connections to handle players joining between the final check and shutdown. Before production use, verify that a graceful Compose stop updates the save files and that a restart restores the world. A successful RCON `shutdown_server` operation means the RCON connection closed. Compose manages intentional container stops. [Checker management API](rcon-reference.md#checker-rcon-api)

## Verification Results and Remaining Tests

| Check | Result |
| --- | --- |
| Same UDP port on distinct IPs | Docker published the same host UDP port on two loopback IPs, each to a separate mock game container on `8777/UDP`. Each address returned a different server's response, and the source matched the address used by the client. |
| RCON interruption while the game runs | Ran a mock game and the current Rust checker in Compose. The first failure showed both `rcon_responded=false` and `/readyz 200`. The third showed `degraded` and `503`. The game container stayed running throughout. |
| Game and checker stop and restart together | The checker's HTTP endpoint became unreachable when both services stopped. After restarting both with Compose, the checker returned a successful probe result. |
| Real connections on two public IPs and router-triggered startup | Still to verify that both games register with PlayFab on `8777/UDP` and an external Steam client joins the correct world. The test must also determine whether the first UDP packet arrives before registration and whether the client retries after startup. |

The first implementation covers **starting stopped servers, recovering always-on servers, and checking readiness** through the host management service and the checker. The public ports can remain `8777/8778`, or use `8777/8777` with two public IPs. UDP-triggered startup and idle shutdown are planned after verification with real client connections.

See the [astro-router development plan](astro-router-development-plan.md) for Rust modules, management APIs, implementation order, and acceptance criteria.
