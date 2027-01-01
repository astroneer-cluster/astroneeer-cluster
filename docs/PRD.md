# Astroneer Cluster Product Requirements

## Goal

Provide one management API to provision, monitor, start, and stop multiple Astroneer servers. Store each server's world and settings on a dedicated volume. Start with single-node K3s and retain the same server model and API contracts when adding failure recovery on multi-node Kubernetes.

## Users and Workflows

- **Operators** authenticate to the HTTPS management API, list their server grants, check readiness, start or stop a selected server, and request game actions. Creating servers also requires a cluster-level grant and an enabled provisioning deployment.
- **Cluster administrators** select a K3s context to inspect namespaces, network exposure, workloads and storage. They manage installation separately from game access.
- **Read-only users** can view status, connected players, and saved games for servers they are authorized to access.
- **Players** connect to the game UDP address assigned to their server. Joining does not start a stopped server. A running server stays up when the last player leaves.
- **Coding assistants** (Claude Code, Codex, Antigravity) install, manage and remove servers for their owner with the manual and the files that `astroctl init` prepares. They ask before they stop a server or change a world.

## Scope and Acceptance Criteria

Connection-triggered startup and idle shutdown are out of scope. Operators control the server through authenticated requests or the always-on policy.

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| P-1 | Authenticated per-server management API | Requests to `/api/{server}/…` reach only the registered server identified by the path. Authentication failures and insufficient permissions receive distinct responses. |
| P-2 | Server start, stop, and readiness | A start request launches the game and checker in one Pod. The server becomes available after a fresh checker probe confirms the world is ready. An explicit stop persists across control service restarts. |
| P-3 | Durable world and settings storage | Two servers use separate PVCs. Scaling one server from `0 → 1` or replacing its Pod restores its previous world and settings and preserves the other server's data. |
| P-4 | Game traffic routing | When each server has a public or test ingress IP, each address uses `8777/UDP`. Servers sharing an IP use distinct ports. Connect with the game client to verify that each address reaches the correct world. |
| P-5 | Multi-node failure recovery | On a cluster using replicated storage, move the same PVC to another node after the game node fails. A control leader change does not start duplicate instances, and clients reconnect at the same address. |
| P-6 | Provision a new game server through `astro-api` | An authorized request puts a game and checker in one StatefulSet Pod in `astro-servers` with its own PVC and a reserved UDP endpoint (the preallocated port for Playit v2 or `8777` for Direct v1). Retry safely across API restarts. Complete the operation after the router installs the route and the checker confirms the world is ready. |
| P-7 | [Authenticated operator CLI](SPEC.md#authenticated-caller-discovery) | A viewer can log in and inspect only their grants while both games are stopped. A rejected token leaves the existing profile usable. The CLI requires no Kubernetes access for API requests. |
| P-8 | [K3s inventory](SPEC.md#k3s-operator-inventory) | On an empty cluster and an installed site, explain namespaces and declared port mappings with the selected context. Report denied reads and distinguish local readiness from a verified external join. Inspection performs no writes or Secret queries. |
| P-9 | [Unified distribution](SPEC.md#unified-operator-distribution) | Operators can stage approved templates offline from the npm package without Git or Python. Test labs require separate resources and explicit targets. Reinstallation preserves site settings. |
| P-10 | [Installation and removal with one command](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md) | On a clean Ubuntu or WSL 2, one command installs K3s, the services and one or more servers, with Playit tunnels or with direct connections to UDP ports of the computer. A second run keeps worlds, certificates and ports. The removal offers a verified backup first and deletes only what the installer created. |
| P-11 | [Backup, restore and admins](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/cli/SPEC.md#world-backups) | One command copies a world to a file while players stay online. A restore saves the current world first, replaces only the saved games and reports whether the world changed. A Steam account becomes an admin without editing files. |
| P-12 | [Replacing the game image](SPEC.md#game-image-of-installed-servers) | One command replaces the image of a stopped server and shows the previous image. The world and the settings survive the change and the way back. |
| P-13 | [Lag diagnosis](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/operate.md#find-the-cause-of-lag) | One read-only command reports server ticks, the internal path, the external latency and the host temperature, and says which values it could not measure. |
| P-14 | [Instructions for coding assistants](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/assistant.md) | A coding assistant can install, manage and remove everything with the manual. It asks for all missing information first, and keys and passwords go only into a private file. `astroctl init` installs rules and skills. An update refreshes them and keeps files that the user changed. |
| P-15 | [Nodes and storage](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/cluster.md) | The user can add and remove Ubuntu nodes, create new worlds on `local-path`, Longhorn or OpenEBS, and move a world with its settings between them. |
| P-16 | [Direct game access](SPEC.md#static-game-access) | An operator can change the sources admitted to one static UDP listener over HTTPS or astroctl, even with the game stopped. Active flows lose access upon revocation or expiry. Verify two independent worlds, authenticated recovery, setup choices and separate consent for gateway changes. |
| P-17 | [Restricted game traffic](SPEC.md#restricted-game-egress) | A prepared world starts, accepts a Steam player, saves and reconnects while prohibited outbound connections from the game Pod fail. Verify rollback and the retained world on disposable infrastructure. |

## Status

- P-1 to P-3 are verified on single-node K3s.
- P-4 is verified with Playit and two Steam clients. The installer can publish the ports without Playit. Steam joins over direct public addresses are still open in [#5](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5).
- P-5 is open in [#42](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42).
- P-6 works on isolated single-node clusters and stays disabled in production ([#8](https://github.com/astroneer-cluster/astroneeer-cluster/issues/8)).
- P-7 to P-15 are released in astroctl. P-15 and the part of P-14 about installing and removing need version 0.11.0 or later. The installation page lists [what is not tested yet](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md#supported-environments).
- P-10 and P-15 on ARM64 have a narrower scope. The astroctl 0.17.0 installer requires x86_64. The [reviewed ARM64 installer](SPEC.md#ubuntu-installer-architecture) completed a single-node installation and reinstall on Ubuntu 24.04 with static worlds on `local-path`. The pinned game v0.1.0 failed to start. [Steam rejoin and recovery](verification/arm64-orbstack.md) used a local Wine 11.19 build and a temporary Mac UDP relay. General ARM64 game support, Playit, mixed or multiple ARM64 nodes and [API provisioning](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49) remain outside the verified scope.
- P-16 and P-17 are design targets in [orchestrator #38](https://github.com/astroneer-cluster/orchestrator/issues/38). They have separate rollout and acceptance gates.
