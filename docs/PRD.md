# Astroneer Cluster Product Requirements

## Goal

Provide one management API to provision, monitor, start, and stop multiple Astroneer servers. Store each server's world and settings on a dedicated volume. Start with single-node K3s and retain the same server model and API contracts when adding failure recovery on multi-node Kubernetes.

## Users and Workflows

- **Operators** authenticate to the HTTPS management API, list their server grants, check readiness, start or stop a selected server, and request game actions. Creating servers also requires a cluster-level grant and an enabled provisioning deployment.
- **Cluster administrators** select a K3s context to inspect namespaces, network exposure, workloads and storage. They manage installation separately from game access.
- **Read-only users** can view status, connected players, and saved games for servers they are authorized to access.
- **Players** connect to the game UDP address assigned to their server. Starting a stopped server on connection depends on verifying how real clients send their first packets.

## Scope and Acceptance Criteria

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

The first implementation covers P-1 through P-3 end to end. Verify P-4 with simulated UDP traffic and a Steam client connection. Verify P-5 with an actual node failure and a restore from an external backup. In the first release, servers start through authenticated requests or the always-on policy. Implement P-6 after the lifecycle and UDP route contracts are verified. [Dynamic server provisioning](SPEC.md#dynamic-server-provisioning)
