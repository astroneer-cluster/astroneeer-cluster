# Server addresses and connection-triggered startup

This page explains why each server needs its own public address or port, and why a connection does not start a stopped server. The [router SPEC](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md) describes how servers start, stop and recover.

**To expose every game on `8777/UDP`, each concurrently running server needs a distinct destination IP.** The Ubuntu installer avoids this with one Playit port for each server. The available documentation and launcher source provide no evidence that an Astroneer server can be selected by DNS name alone when multiple names share a public IPv4 address and UDP port. [mc-router backend selection](https://github.com/itzg/mc-router/blob/6db9de729ce9db0da2cfb5676f6bfedaf938964c/server/connector.go#L366-L395), [System Era dedicated server setup](https://blog.astroneer.space/p/astroneer-dedicated-server-details/)

## Selecting a server on the same game port

| Connection address | Concurrent server routing |
| --- | --- |
| `main.example.com:8777` and `second.example.com:8777` resolve to distinct public IPv4 addresses | Route game traffic by destination IP. Set each server's `PublicIP` to its respective public IP and keep `[URL] Port` in `Engine.ini` at `8777` for both servers. |
| Both domains resolve to the same public IPv4 address and use port `8777` | A general UDP relay has no information to distinguish the domains. There is also no verified public evidence that Astroneer supplies the target hostname in the first game packet. |
| Ports `8777` and `8778` share one public IPv4 address | Select the server by destination port. The [Compose installation guide](../guides/dedicated-server.md#add-servers-on-the-same-host) uses this arrangement for two projects. |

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

### `nip.io` names and a single public port

DNS queries returned `192.168.20.37` for both `factory.192.168.20.37.nip.io` and `second.192.168.20.37.nip.io`. With `:8777` appended, both addresses have the same destination. The HTTPS management service `astro-api` can read the request hostname or the `/api/{server}/…` path. The game UDP receiver never receives the name queried through `nip.io`, so the observed Astroneer connection behavior cannot use two names sharing an IP and port as game server selection keys. [nip.io DNS behavior](https://nip.io/), [UDP specification](https://datatracker.ietf.org/doc/html/rfc768), [System Era server connection addresses](https://blog.astroneer.space/p/astroneer-dedicated-server-details/)

To keep the client-facing port at `8777/UDP`, **assign an ingress IP per server**. With a K3s load balancer such as MetalLB assigning distinct ingress IPs, two `LoadBalancer` Services can select the same router Pod and forward traffic to different listener ports. The router chooses the downstream game server by the listener port. The addresses and ports below are design examples. Only DNS resolution was verified for `.37` and `.38`. Reserve two usable addresses on the deployment network. [MetalLB per-Service IP assignment](https://metallb.io/usage/#requesting-specific-ips), [Kubernetes Service port mapping](https://kubernetes.io/docs/concepts/services-networking/service/#defining-a-service)

| Example LAN address | Router Pod listener | Downstream game Service | Game Pod listener |
| --- | --- | --- | --- |
| `factory.192.168.20.37.nip.io:8777` | `18777/UDP` | `factory-game.astro-servers.svc:8777/UDP` | `8777/UDP` |
| `second.192.168.20.38.nip.io:8777` | `18778/UDP` | `second-game.astro-servers.svc:8777/UDP` | `8777/UDP` |

Both game Pods keep `8777` in `Engine.ini`, and both game Services use `8777`. The relay separates the servers by its own listener ports. AstroTuxLauncher queries PlayFab using `PublicIP:Engine.ini Port`, so the game advertises the port in its own configuration. During deployment, verify that each external `IP:8777` connection address is registered with PlayFab. Successful DNS resolution for private IPs verifies only DNS. Entering the DNS name in the official client and joining the server still needs testing. [AstroTuxLauncher registration flow](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L762-L846)

In a simulated loopback test, the same UDP port on distinct IPs forwarded traffic through different router listener ports to two separate backends. Each client received the correct backend's response from the same IP and port it had contacted.

## Startup on connection and idle shutdown

- **A connection does not start a server.** In the live test, Steam showed the stopped server as offline with **Join** disabled, and the client sent no packet. A UDP listener therefore has nothing to react to. Start servers with an authenticated request or the always-on policy. The launcher registers a new PlayFab lobby only after the game process has started. [Launcher registration](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L767-L846)

- **If a later client sends packets to a stopped server,** the router could keep the public `IP:port` and accept them as start requests. That needs one start for all requests to the same server, rate limits by source and server, and a test that client retries succeed once the game is ready. The waiting message of `mc-router` uses the Minecraft Java protocol and has no counterpart here. [mc-router behavior during startup](https://github.com/itzg/mc-router/blob/6db9de729ce9db0da2cfb5676f6bfedaf938964c/README.md#docker-auto-scale-updown) · [Open question](https://github.com/astroneer-cluster/astro-router/issues/10)

- **Idle shutdown.** Disable this by default. On servers where it is enabled, count idle time only while successive fresh checker `GET /players` responses return an empty array. Reset the timer when a query fails or a new start request arrives. Recheck players and in-flight management commands immediately before stopping. The router must be able to pause new incoming connections to handle players joining between the final check and shutdown. Before production use, verify that a graceful Compose stop updates the save files and that a restart restores the world. A successful RCON `shutdown_server` operation means the RCON connection closed. Compose manages intentional container stops. [RCON reference](https://github.com/astroneer-cluster/astro-checker/blob/main/docs/rcon-reference.md)

## Verification results and remaining tests

| Check | Result |
| --- | --- |
| Same UDP port on distinct IPs | Docker published the same host UDP port on two loopback IPs, each to a separate mock game container on `8777/UDP`. Each address returned a different server's response, and the source matched the address used by the client. |
| RCON interruption while the game runs | Ran a mock game and the current Rust checker in Compose. The first failure showed both `rcon_responded=false` and `/readyz 200`. The third showed `degraded` and `503`. The game container stayed running throughout. |
| Game and checker stop and restart together | The checker's HTTP endpoint became unreachable when both services stopped. After restarting both with Compose, the checker returned a successful probe result. |
| Two worlds at the same time | Two Steam clients played in two worlds at the same time over Playit. Two public IPv4 addresses that both use `8777/UDP` still need a test. [Evidence](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5) |
| Join to a stopped server | The server showed as offline with **Join** disabled and the client sent no packet. |
