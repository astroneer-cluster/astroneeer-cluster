# Astroneer Cluster System Specification

## Service Deployment

| Component | Namespace and responsibilities |
| --- | --- |
| `astro-api` | Separate Pod in the `astro-router` namespace. Handles HTTPS authentication, authorization, and management API routing. Provisions new game servers in `astro-servers`. |
| `astro-router control` | Runs in the `astro-router` namespace. Installs routes for registered servers, manages the StatefulSet `scale` subresource, and handles start, stop, and recovery. |
| `astro-router relay` | Runs in the `astro-router` namespace. Forwards game UDP traffic to internal Services. It runs without permission to modify Kubernetes resources. |
| Game + `astro-checker` | A StatefulSet per server in the `astro-servers` namespace. When running, each server has one Pod whose dedicated game and checker containers share loopback. |

Management HTTPS enters through `astro-api`. Game UDP enters through the relay. The checker is accessible only through an internal `ClusterIP`. A NetworkPolicy admits checker traffic from `astro-api` and the controller and game UDP from the relay. The checker verifies the caller's identity and checks management and read permissions separately. RCON uses `1234/TCP` over the game Pod's loopback interface. The controller can read registered workloads and their route reservations. Its game workload write permission covers the StatefulSet `scale` subresource.

## Managed Kubernetes deployment guides

The [cloud deployment guides](../deploy/README.md) cover a fresh, isolated deployment of the two static servers on GKE Autopilot or EKS Fargate. Use the lifecycle and relay templates with provider-specific storage, ingress and access controls. Preserve one writer per world, private checker and RCON access, and a distinct advertised UDP endpoint for each server.

Before applying a site overlay, render it locally and check the images, storage, initial replica counts and endpoint mappings. Verify the checks against the unmodified K3s overlay and a prepared example for each provider. On a live test cluster, verify independent Steam joins, authenticated lifecycle operations, access isolation and world recovery after Pod replacement. Record those results separately from local checks.

## Ubuntu installer architecture

The [astroctl 0.17.0 installer](https://github.com/astroneer-cluster/astroneeer-cluster/releases/tag/astroctl-v0.17.0) requires `x86_64`. Version 0.18.0 includes the [host checks from #189](https://github.com/astroneer-cluster/astroneeer-cluster/blob/6da3dae3a2adfd17d0353b077afc5be2923a3fca/scripts/k3s/ubuntu-setup.sh#L1463-L1472). Preserve the existing x86_64 paths and accept Ubuntu 24.04 running natively on `aarch64`, including an ARM64 guest. Reject ARM64 WSL, second-node requests and unsupported architectures before installing packages or changing the cluster.

The ARM64 verification scope is one systemd node, static worlds and a separate `local-path` PVC per world. Run as a regular user with sudo and free TCP ports 80, 443, 6443 and 10250. Verify the Ready node reports `arm64`, then check management access and game readiness separately. ARM64 multi-node and mixed-architecture clusters, other storage classes and [API-created worlds #49](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49) are outside this scope.

Installation and removal require a successful privileged command before changing the site. A host that permits passwordless commands must work even when `sudo -v` requires a password. When a settings file supplies a password, validate it independently of any cached credentials.

For [#190](https://github.com/astroneer-cluster/astroneeer-cluster/issues/190), an owned disposable guest that stopped at preflight can be deleted when only an empty setup directory remains and K3s has no installation files. An installed service must start and uninstall successfully before deletion. Preserve the guest if cleanup fails.

Reuse a compatible Node.js installation. Otherwise select exactly one Node 24 Linux tar.xz archive from SHASUMS256.txt, using `x64` for `x86_64` and `arm64` for `aarch64`. Verify the archive before extraction. Missing, ambiguous or invalid entries and checksum failures stop installation.

The [OrbStack record and image pins](verification/arm64-orbstack.md) distinguish the installer cycle, the v0.1.0 startup failure and the local Wine 11.19 recovery test. The operator closed [#187](https://github.com/astroneer-cluster/astroneeer-cluster/issues/187#issuecomment-8292954923) after a Steam rejoin through a temporary Mac relay. Before expanding the [support matrix #188](https://github.com/astroneer-cluster/astroneeer-cluster/issues/188), test each access path with the proposed release image and standard startup. Verify external Steam joins, direct source and reply handling and managed ACLs, private Playit ingress, clean shutdown and world recovery after restart, independent Pod replacement and reinstall.

## Installation home

The Ubuntu installer, astroctl and the Compose installer share one folder for their files. Keep runtime data outside Git. The home of astroctl and the Compose installer comes from `--home PATH`, then a nonblank `ASTRONEER_HOME`, then `~/.astroneer`. The Ubuntu installer and uninstaller always use `~/.astroneer`. Resolve all paths below relative to that home.

| Path | Ownership and lifetime |
| --- | --- |
| `.env` | [Private installer settings and CLI language](cli/SPEC.md#scope-and-ownership). The Ubuntu installer creates a missing template on installation or update. Existing files and links belong to the operator and are preserved through removal. |
| `installs/dedicated-server/<version>/` | A complete dedicated server build. Populate a new version once, leave its `Astro/Saved/` mount point empty and share the build read-only. |
| `servers/<id>/` | One Compose project with `compose.yml`, `compose.checker.yml` and its own `launcher.toml`. Use the same ID for the directory, Compose project, checker and any router registration. |
| `servers/<id>/saved/` | One writable game tree containing `Config/WindowsServer/`, `SaveGames/` and `Backup/`. Keep join and RCON passwords in this server's private game configuration. |
| `servers/<id>/run/` and `servers/<id>/checker-data/` | The checker creates the transient `run/checker.sock` socket and retains operation history in `checker-data/operations.sqlite3`. |
| `registry/compose-projects.json` | Optional operator-managed router registry mapping IDs to canonical absolute project directories. |
| `backups/<id>/` and `tests/` | Protected per-server recovery copies and separate disposable test projects. |
| `setup/`, `site/`, `pki/` | Answers and logs, deployment files, and certificates with management tokens of the [Ubuntu installer](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md#where-the-files-are). |
| `storage/`, `backup/` | Worlds of an installation by the Ubuntu installer, and archives written by `astroctl backup` and the uninstaller. |
| `cluster/` | [Staged K3s deployment files](../scripts/k3s/README.md#initialize-the-installation-home) of `astroctl cluster install`. Kubernetes stores worlds on dedicated PVCs. The Ubuntu installer uses `site/cluster/` instead. The Ubuntu uninstaller never deletes this folder, because it can hold files and older worlds of the operator. It names the folder below its plan. |

From the orchestrator checkout, `python3 servers/install.py <server-id> --install-dir PATH` creates a fresh project from an existing build. It leaves existing projects, Docker state and registry entries under operator control. Use the [server ID rules](#request-and-durable-state). Build or provide the checker image before starting both services. Pass `--project-name <id>` to Compose so an inherited `COMPOSE_PROJECT_NAME` cannot override the project identity.

Bind the selected build read-only at `/astrotux/AstroneerServer` and explicitly mount that project's `saved/` read-write at `/astrotux/AstroneerServer/Astro/Saved`. Start the launcher directly with `AutoUpdateServer=false` so startup skips the upstream image's installation step. The checker reads only the project's INI directory from game storage, shares the game's loopback for RCON and writes to its own socket and state directories. Publish only the game UDP endpoint. Use a unique binding per project and match the advertised port, host port and `Engine.ini` port.

Configure the game service with `stop_signal: SIGINT` and `stop_grace_period: 2m` so the pinned launcher handles graceful shutdown. Verify that it exits within the grace period and that a restart restores a known saved change.

For our image with the Rust launcher, run `/usr/local/bin/astro-game-launcher start -c /config/launcher.toml` with `AutoUpdateServer=false` against the same read-only build and private writable Saved mount. Reject an incomplete build before changing settings. Compose still uses the earlier image by default. Pass `--game-image ghcr.io/astroneer-cluster/astroneer-game-server` with a tag or digest to use ours.

Verify two projects can share one build with separate world data, sockets, operation history and UDP endpoints. Prepare updates in a new version directory. Save, stop and back up one project at a time. Change its build mount, recreate its containers and verify the selected world and checker identity while the other project stays available. Retain the previous build, project configuration and saved data for rollback. [Installation and recovery procedures](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/guides/dedicated-server.md)

### Compose readiness for the local router

For [checker #20](https://github.com/astroneer-cluster/astro-checker/issues/20), extend `GET /status` on `run/checker.sock` with `local.probe_started_at` and `local.sample_age_ms`. Record the start in UTC RFC 3339 before reading game settings. Keep `local.checked_at` as the UTC completion time of that probe. At response time, report the elapsed whole milliseconds since its start using a monotonic clock. Use the same sample for all three fields, including failed probes. Return null for all three before the first completed probe. Older checkers omit the two new fields. Keep the management HTTPS, SSE and K3s health contracts unchanged.

For [router #9](https://github.com/astroneer-cluster/astro-router/issues/9), inspect the game and checker before and after the request. Require the same running instances, identified by container ID, start time and network namespace, with the checker sharing the game's namespace. Require the registered server ID, a ready state, a bound UDP port, an RCON response and a nonblank world. The game must have started strictly before the probe, and the probe must have started at or before completion. Accept an age from 0 through 30000 ms. Missing or invalid evidence leaves readiness unconfirmed. Integrate the checker first and verify that a restart during a probe invalidates the old result.

### Durable Compose operations and local control

For [router #9](https://github.com/astroneer-cluster/astro-router/issues/9), opt in on a Linux Docker host with the [registered Compose projects](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md#local-compose-runtime) in `ROUTER_COMPOSE_REGISTRY_FILE`. As root, use `astro-router compose-init <server-id>` to create missing state for one project with on-demand policy, automatic intent and no operations. Bind the record to the registered ID and canonical project directory. Initialization preserves existing records and takes the same exclusive writer lock as `astro-router compose-control`. Keep Docker access in the host adapter and accept only registered IDs. Preserve the `compose-runtime` commands, direct UDP bindings and world mounts.

Store each project's state in `/var/lib/astro-router/compose/<server-id>.json`. Serve HTTP locally on `/run/astro-router/compose.sock`, separate from the checker's `run/checker.sock`. Require root ownership, mode `0700` on the two containing directories and `0600` on state files and the socket. Reject symlinks and unsafe ancestors. Acquire the writer lock before removing a stale socket. On shutdown remove only the socket inode this process bound. Require peer UID 0 via `SO_PEERCRED`. Expose no network listener.

| Request | Response |
| --- | --- |
| Empty `POST /servers/{id}/start` or `POST /servers/{id}/stop` with one `Idempotency-Key` of 1–128 visible ASCII characters without spaces | `202` for new or active work, `200` for a completed replay |
| `GET /servers/{id}/operations/{operation_id}` | `200` for that project's operation in any state |
| `GET /servers/{id}/status` | `200` with `server_id`, `ready` and `reason` from `compose-readiness`, including a stopped game, an unavailable checker and an RCON failure |

Return JSON with `Cache-Control: no-store`. Both submission and lookup return `server_id`, `operation_id` (`router-<uuid>`), `action`, `state` and nullable `reason`. Active states are `queued` and `running`. Terminal states are `succeeded`, `failed` and `interrupted`. Reject malformed requests with `400`, unknown projects or operations with `404`, new opposing transitions with `409`, and unavailable state or exhausted capacity with `503`. A status request returns `503` if the project lock is busy or Docker is unavailable.

Scope replay to the project, local root actor, action and key. Concurrent requests for the same transition share an operation. Retain each association while active and for 24 hours after completion. At 512 associations per project allow lookups and replays but refuse new keys. Persist intent, operation ID, associations, deadline, retry state and result by atomic replacement with file and directory sync. Commit acceptance before replying and each attempt before invoking Compose. Treat missing or invalid state as unavailable.

Serialize state updates per project. Keep submissions and operation lookups independent of the Docker project lock. Workers and status probes take the same project lock as `compose-runtime`. Keep the lock until the bounded child command exits, even if the controller dies. A busy lock or failed inspection defers work without spending an attempt or extending the deadline. Revalidate the registration and inspect both containers before each decision, including after controller replacement or a command timeout. Apply the same service and container safety checks as `compose-runtime`. Resume active operations with the original deadline and retry history. Fail expired work before issuing any command. Without an active operation the controller leaves the containers alone. Preserve explicit stop across restarts.

Allow 15 minutes for start and five for stop. Defer only startup during Docker recovery. Stop uses the configured grace periods and succeeds when both services have stopped. Limit mutations to five attempts with waits of 2, 4, 8, 16 and 32 seconds. After the last wait, fail if the containers still need a mutation. Once both are running, wait for [current readiness](#compose-readiness-for-the-local-router) until the start deadline, even after the fifth attempt. A checker or RCON outage alone cannot justify a game restart. A network namespace mismatch requires the operator to rejoin the checker to the running game as described in the router's Compose contract.

With two isolated projects and real checkers, kill and replace the controller during a Compose command. Verify retry exhaustion, timeouts, key retention and capacity, conflicting requests and explicit stop. Test denied socket access, unsafe paths, a second writer and damaged state. A delayed command or invalid record in one project must leave the other responsive, with its containers, sockets, world and UDP mapping intact.

## Shared Management Contract

| Public route | Internal request |
| --- | --- |
| `GET /api/me` | Read the authenticated caller and configured grants from `astro-api` |
| `POST /api/servers` | Submit a new server provisioning operation to `astro-api` |
| `GET /api/{server}/status` · `/players` · `/saves` | Read API on the selected checker |
| `POST /api/{server}/start` · `/stop` | Start or stop the server through the router control API |
| [Planned `/api/{server}/ip-acl` routes](#ip-acl-management) | Read and change one static listener's policy through router control |
| `POST /api/{server}/actions` | Submit a supported RCON action to the selected checker |
| `GET /api/{server}/operations/{id}` | Retrieve the result from the service that owns the operation |

Use an immutable, registered server ID for `server`. The registry includes existing operator-managed servers and servers created through the management API. Callers cannot supply arbitrary paths or remote URLs in management requests. Return `401` for authentication failures, `403` for insufficient permissions, `404` for a missing registration or operation, `409` for conflicts, and `503` for temporary service outages. Return `202` for a new asynchronous operation with a reference clients can use to retrieve it. When the same request is submitted again, return the existing operation. The reference must identify both the server and the service that owns the operation.

To start the game, set the StatefulSet to `1` replica and check the current Pod's latest checker `/status`. Verify `ready`, the UDP binding, the RCON response, and the world name together. Check PlayFab registration and real external connections separately. To stop the game, scale the StatefulSet to `0` and retain the server's PVC. If Docker or Kubernetes is already recovering the game, avoid issuing another start or restart.

### Authenticated caller discovery

Send exactly one `Authorization: Bearer <token>` header over verified HTTPS. `GET /api/me` uses the same configured credentials as game requests and returns `200` with just the authenticated actor, cluster grants and server grants. The example viewer has a single grant.

```json
{"actor":"viewer","cluster_permissions":[],"servers":{"factory":"view"}}
```

The `servers` map contains `view` or `operate` for each granted ID and may be empty. It can include preassigned IDs before registration. The `cluster_permissions` array contains `"servers:create"` only for a caller with that grant. Provisioning can still be disabled. Check registration and readiness separately. Discovery works with both games stopped and makes no request to Kubernetes, a checker or router. Ignore public identity and permission claims. Missing, invalid or duplicate credentials return `401` with `WWW-Authenticate: Bearer` and `{"code":"unauthenticated"}`. Unsupported methods return `405` with `Allow: GET`. Set `Cache-Control: no-store` on all responses. [API schema](https://github.com/astroneer-cluster/astro-api/blob/main/docs/openapi.yaml)

The [astroctl client](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/astroctl.md#sign-in) validates the origin, certificate and discovery response before replacing its profile. Keep only the HTTPS origin and local token and optional CA file paths. Reread the token for each invocation. Never follow redirects, print credentials or fall back to insecure transport. Logout forgets the profile. Revoke a credential at the API and roll the affected Deployment to remove access. All game operations continue to enforce their own permissions.

### K3s operator inventory

Use separate Kubernetes credentials and an explicit context for live inspection. Offline guidance describes expected resources. Live reports include discovered namespaces, workload state, Services and declared ports, Ingress and storage. Include unknown namespaces and distinguish missing resources from denied or incomplete reads. Exclude Secret queries, raw objects and container environment values. Keep human-readable and JSON output consistent. Service and Pod port declarations describe routing intent. Verify effective network isolation, external UDP and Steam joins independently.

For a new installation, stage approved files under the operator's installation home and preview the selected overlay. Require explicit application to a fresh target. Keep state and occupied slots outside declarative pruning. Preserve live replica intent and both PVC retention policies during upgrades. The [deployment guide](../deploy/k3s/README.md) defines image, certificate and storage prerequisites.

### Checker health over K3s

The checker Service provides read-only health access to router control at `https://{server}-checker.astro-servers.svc:8443/status`. This listener requires mTLS. Issue the checker certificate for its Service DNS name and use a dedicated client CA for router control health credentials. Mount the health certificates and private keys from Kubernetes Secrets and allow only router control to connect to the Service port. Use a TCP readiness probe for the checker listener so the Pod can report status while the game is loading. Supply the checker's Pod UID through the Downward API. The management listener for `astro-api` uses a separate port and client CA.

The router accepts status only for the expected server and current Pod UID. It checks age against a 30-second limit and requires the observation to start strictly after the current game container entered its running state. Before committing startup, confirm that the Pod and game container identity are still current. Exercise wrong and missing client certificates, mismatched Pod UIDs, stale status, and game container restarts. Verify that a slow RCON management operation does not stop health updates, and that the Unix socket remains usable by Compose. [Checker contract](https://github.com/astroneer-cluster/astro-checker/blob/main/docs/SPEC.md#k3s-health-api) · [Router contract](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md#checker-readiness)

### Management transport

The single-node management deployment terminates public HTTPS at the cluster ingress and reaches a private `astro-api` Service on TCP `8080`. The API accepts bearer credentials that the operator provisions and maps each verified identity to per-server view or operate grants. Mount credentials from a Secret. Resolve targets through the static server registry. Use the same lowercase DNS label format as provisioning and reserve `servers` for collection routes. The public status route is `GET /api/{server}/status`. It returns the selected checker's authenticated management status. Invalid or missing authentication yields `401`, an unknown server yields `404`, and denial for a known server yields `403`. An unavailable checker or invalid upstream response yields `503` for that server.

Enable the checker's management listener separately at `https://{server}-checker.astro-servers.svc:8444`. The checker uses a certificate valid for its Service name and requires a client certificate from a dedicated CA that issues checker management credentials only to `astro-api`. Permit only the API Pod to connect to this port. Keep port `8443` and its distinct client trust for router health. Configure the management listener through `CHECKER_MANAGEMENT_LISTEN`, `CHECKER_MANAGEMENT_TLS_CERT_FILE`, `CHECKER_MANAGEMENT_TLS_KEY_FILE`, and `CHECKER_MANAGEMENT_CLIENT_CA_FILE`.

On the authenticated management connection, the API sends exactly one value for each of these headers. The API derives them from its verified caller, grants and registry entry for each request.

| Header | Value |
| --- | --- |
| `X-Astro-Actor` | The stable caller ID, with 1 to 128 characters from `A-Z`, `a-z`, `0-9`, `.`, `_`, `:`, `@`, and `-` |
| `X-Astro-Permission` | `view` or `operate`. The operate permission includes view |
| `X-Astro-Server-Id` | The registered server ID, equal to the checker's configured ID |

The management listener serves `GET /status`, `GET /players`, `GET /saves`, `POST /actions`, and `GET /operations/{id}` using the checker's existing JSON schemas. Reject missing, invalid or insufficient delegation with `403` and mismatched server or operation ownership with `404`. Require operate permission to submit actions. Require current view permission and the submitting actor to read an operation. Scope action idempotency to the server and verified actor. Return `202` for a new action, `200` for a matching replay, and `409` when the key is reused with different inputs. Keep Linux peer identities and existing Unix socket operations available for Compose. The API verifies the upstream certificate and server ID, disables redirects and bounds the status response to 64 KiB and the request to three seconds.

Deploy the router control API at `https://astro-router-control.astro-router.svc:8443` with a dedicated client CA for `astro-api` router control credentials. Supply the serving listener and PEM paths through `ROUTER_CONTROL_LISTEN`, `ROUTER_CONTROL_TLS_CERT_FILE`, `ROUTER_CONTROL_TLS_KEY_FILE`, and `ROUTER_CONTROL_CLIENT_CA_FILE`. `GET /servers/{id}` returns the registered server ID, policy, desired state, observed state, a reason, and a nullable checker timestamp. It distinguishes a stopped workload from an unready game or unavailable checker. An unknown registration yields `404`. An unavailable or untrustworthy Kubernetes read yields `503`. Use `ROUTER_REGISTRY_FILE` for the approved registrations and scope read access to their StatefulSets and Pods in `astro-servers`.

In the single-node acceptance test, exercise two servers, role enforcement, cross-server isolation, rejected certificate identities, and failure of one checker while the other remains queryable. Confirm that router health and checker management ports remain separately scoped, and that none of the internal Services is exposed by the public HTTPS ingress.

### Management operation references

The public operation reference is the registered server ID together with an owner-prefixed, canonical lower-case UUID. Use `checker-<uuid>` for game commands, `router-<uuid>` for lifecycle, and `api-<uuid>` for provisioning. The public API resolves the owner once and forwards only to that server's configured owner. Return `404` for an invalid, missing or unauthorized operation reference. The public `Location` on acceptance or replay is the relative `/api/{server}/operations/{id}` URL constructed by the API. The common response contains `server_id`, `operation_id`, and `state`. Owner-specific lookup fields describe the action and its progress without exposing raw internal errors. New requests return `202`. Owners return the same operation for matching retries and may return `200` under their contract. A successful operation lookup returns `200` in every operation state.

For player and save reads, forward only the corresponding registered checker route and its defined JSON fields. For game actions, require the target server's operate grant, one `Idempotency-Key` of 1 to 128 visible ASCII characters without spaces, and a supported JSON action within the checker's 4096-byte limit. The API forwards the verified actor, permission, server ID and key to the checker. In public references the API prefixes the checker UUID. In checker calls the API uses the bare UUID. Check the response's ID and required fields before reporting the operation. Require view permission and the submitting actor when looking it up. Map an explicit idempotency conflict to `409`, and map unavailable or invalid upstream responses to `503`.

### Single-controller lifecycle

Game traffic and player counts never change the desired state. The relay cannot request a start when a client sends a datagram. The controller never stops a server because it has no players or no traffic. Authenticated commands, first start during provisioning, the always-on policy and recovery continue to follow the recorded lifecycle intent. Preserve explicit stops and maintenance during recovery.

On the authenticated router control connection, use the same three delegated identity headers for lifecycle operations. `POST /servers/{id}/start` and `POST /servers/{id}/stop` accept an empty body for static servers and require operate permission and one `Idempotency-Key` of 1 to 128 visible ASCII characters without spaces. Use `GET /operations/{id}` for lookups, with the same target server header and current view permission. Require that the actor submitted or joined the operation. The router accepts its owner-prefixed ID. Return `202` for new or active work, `200` for a terminal replay, `409` for opposing in-progress work or maintenance, and `404` for unknown or out-of-scope operations. Use `400` for an invalid submission body or key, `403` for invalid delegation or inadequate permission, and `503` when Kubernetes or durable state is unavailable. The result adds the `start` or `stop` action and a stable reason when applicable to the common operation fields.

Enable initial lifecycle processing with `ROUTER_LIFECYCLE_ENABLED=true` on a single controller. Before enabling it, create one `astro-router-state-{id}` ConfigMap per registered server in `astro-router` and seed `data["state.json"]` with the `server_id`, `intent` set to `automatic`, and an empty `operations` array. Persist explicit intent, operation associations and deadlines with a `resourceVersion` precondition. Treat absent or invalid state as unavailable. An operator can put a server in maintenance or clear maintenance via an explicit update while the controller is quiesced. A start request cannot clear maintenance. Only adjust the registered StatefulSet's scale with a current resource version and a safe PVC retention policy.

Scope request replay to the actor, server and action. Concurrent requests for the same transition can share one operation, with each authorized join persisted for polling. Retain active associations and associations completed within the last 24 hours. Bound the number of associations to 512 per server. At capacity, reject new associations with `503` and continue to serve replays and existing operations. Use a fresh key for each distinct command and retry within that retention window. The initial startup deadline is 15 minutes and the stop deadline is five minutes. Apply bounded backoff to transient errors and reconcile interrupted work against the current Pod and checker observation. Multi-controller activation requires Lease ownership and the multi-node verification plan.

### Graceful K3s game termination

For [cluster issue #4](https://github.com/astroneer-cluster/astroneeer-cluster/issues/4#issuecomment-7885417058), use the same game-only `preStop` hook on static StatefulSets and revision 4 Playit v2 and Direct v1 workloads. Keep `terminationGracePeriodSeconds: 120`, the existing PVC retention rules and separate container process namespaces. On fresh installations stage Deno from its pinned init image in a per-Pod emptyDir, mount the executable read-only in the game container, and use its TypeScript FFI for Linux pidfd operations. Staging must succeed again on the same emptyDir, because a node restart recreates the Pod sandbox and reruns the init containers. Require glibc with pidfd_open and pidfd_send_signal. Run the INI update with a pinned Node 24 init image where the profile calls for it. Mount the versioned immutable hook ConfigMap read-only in the game container. The checker receives no hook, new mount or signal.

The hook is for the earlier image. Our image runs its launcher as PID 1 and handles SIGTERM itself, so the hook finds nothing to signal there. In the earlier image, Bash runs as PID 1 and starts `python3 AstroTuxLauncher.py start`. Select a single direct child with that exact argument vector. Signal it once with SIGINT through a Linux process file descriptor to prevent PID reuse. Return immediately after signaling. The pinned Bash entrypoint has no SIGTERM handler as PID 1 and waits for its foreground launcher. Kubernetes enforces the remaining grace period. Waiting for Bash to exit from inside the container can cause the hook itself to receive SIGKILL as the PID namespace exits. If no launcher is running, return without signaling another process. Fail on ambiguous matches.

Approve each changed template under a new revision. A previous registration must retain its original bundle and admission rules until a separately verified migration. Verify both static worlds, all provisioning profiles and rejection of a modified hook. In an isolated pair, record launcher shutdown and game exit 0 before the deadline, then check the saved change, settings, original PVC and peer isolation after restart and separate Pod replacement. Record actual Steam gameplay independently of API stop completion.

### Game image of installed servers

The [Ubuntu installer](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md) gives new servers `ghcr.io/astroneer-cluster/astroneer-game-server` pinned by digest. A server that already exists keeps its image when the installer runs again, whether the game is stopped or running. For a server with the earlier image `ghcr.io/birdhimself/astroneer-server`, the installer prints the command that replaces it. API-created servers use the image approved for their registration revision.

For [#210](https://github.com/astroneer-cluster/astroneeer-cluster/issues/210), the astroctl 0.19.0 Ubuntu installer pins router v0.4.0, checker v0.3.0 and [game v0.1.2](https://github.com/astroneer-cluster/astro-game-server/releases/tag/v0.1.2) with Wine 11.23 for new static servers on both architectures. The [inventory](../cli/updates.json) must recognize both previous game releases and report v0.1.2 as available. The optional shared-build Job and its game must both use the v0.1.0 digest. Refuse selection for other images without changing the server. An update notice never authorizes an image change.

One static Pod template starts both images, so that replacing the image and going back need no other change. The start command copies `launcher.toml` and then runs `/usr/local/bin/astro-game-launcher serve` when the image has this launcher, otherwise the `/entrypoint.sh` of the earlier image. The world, the settings, the `configure-game` init container, the checker, the ports and the PVC are the same for both. The `preStop` hook stays. In our image it finds no Python launcher and returns without a signal, and the launcher as PID 1 handles the SIGTERM that follows within the grace period of 120 seconds. Remove the hook and the earlier entrypoint only when no supported server uses the earlier image.

`astroctl cluster upgrade SERVER --image NAME@sha256:DIGEST` replaces the image of one stopped static server in either direction. When the image changes, it also gives a server of an earlier installer the start command above in the same conditional patch, and the preview shows the new command. It changes no replica count, PVC or other setting. It recognizes only the exact command of these installers. Any other command stays as it is. The installer that prints the replacement command must also install an astroctl version with this behaviour, so release both together.

Accept a replacement when, on a disposable installation that began with the earlier release (verified in [#118](https://github.com/astroneer-cluster/astroneeer-cluster/pull/118) on WSL 2 with Ubuntu 26.04 and `amd64`, but not on Ubuntu without WSL, with `arm64` on K3s, with several players or in long sessions):

- the world, the server name, the password and the owner are the same after the replacement, after a restart of the new Pod and after the way back,
- the checker reports `ready` and an FPS value, a client outside the network gets a reply over UDP, and a player joins from Steam before and after the replacement,
- a stop ends the game with exit code 0 inside the grace period, and the last save is there after the next start,
- another run of the installer keeps the chosen image.

### Access from outside K3s to installed servers

The Ubuntu installer decides how traffic reaches the services from outside the cluster ([#146](https://github.com/astroneer-cluster/astroneeer-cluster/issues/146)).

| | With Playit (`PLAYIT=yes`) | Without Playit (`PLAYIT=no`) |
| --- | --- | --- |
| Game UDP | Playit agent → `<id>-relay` Service → relay. No port of the computer is open, because it would bypass the Playit firewall. | UDP port of node 1 → relay, as `hostPort` of `astro-router-relay` |
| Advertised address | Address and port of the tunnel | `PUBLIC_IP` and the same port on every hop, from 8777 upwards |
| NetworkPolicy | `relay-from-playit`, `playit-egress` | `relay-from-outside` admits any source to the registered UDP ports only |
| Relay placement | Any node, or one per node with a second agent | Node 1, because routers forward the port to its address |

- `hostPort` keeps the client address. A `LoadBalancer` Service of K3s would replace it, and all players would share the relay limit of 32 flows per source. The `<id>-relay` Services stay `ClusterIP` in both modes, which `astroctl delete` requires.
- An installation from before this choice, a cluster with `playit-agent` and WSL default to `yes`. A Playit key in the settings means `yes`. Any other new installation defaults to `no`. The last answers are in `setup/network.env`, because `astroctl delete` rejects unknown lines in `servers.env`.
- A change between the modes changes the advertised addresses, so the installer refuses it while a game runs. Afterwards it removes the objects of the other mode, including the Secret of the Playit agent.
- `astro-api` stays behind the HTTPS ingress in both modes. A second Ingress rule without a host serves `/api` at any address of the computer. The ingress certificate also names `127.0.0.1`, the address of the computer outside WSL and, without Playit, `PUBLIC_IP`. Clients that connect to an address send no server name, so a `TLSStore` named `default` in `astro-router` makes it the default certificate of Traefik. If another namespace already has a default `TLSStore`, the installer leaves out its own.
- Router control, checker, RCON and the plain HTTP port of `astro-api` stay inside the cluster.

Acceptance criteria: a client outside the cluster gets every UDP reply from the right server and the relay sees its address. `GET /api/me` at the address of the computer verifies against `ingress-ca.crt` and returns 401 without a token. Ports 8080, 8443, 8444, 8445 and 1234 of the computer are closed. The first criteria passed on K3s v1.35.5 with echo programs in place of the games. Joining from Steam at a direct public address is open in [#5](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5).

## Static game access

This is the target contract for [#152](https://github.com/astroneer-cluster/astroneeer-cluster/issues/152). The [current installer](#access-from-outside-k3s-to-installed-servers) remains compatible. Keep dynamic provisioning disabled. An IP access control list (ACL) applies only to game UDP. Player-name whitelists, HTTPS management, private checker probes and loopback RCON keep their own authorization. Operators must be able to recover a locked listener through HTTPS while the world is stopped.

### Source and setup

For [#157](https://github.com/astroneer-cluster/astroneeer-cluster/issues/157), select a connection method for each new server ID before network changes. Keep private per-server endpoint and ownership records separate from strict `servers.env`. Preserve the installation-wide `PLAYIT=yes` or `no` settings of old servers as Playit or direct with unknown mapping ownership. Never repeat external changes on restart or silently switch other worlds. Render mixed installations by port. Only direct listeners have a host port, and only tunnel ports admit the agent. If a combination cannot preserve isolation, stop before changes and explain the conflict.

1. **Playit** selects a validated existing UDP tunnel and matching local target. Keep keys private. Show the selected address, port and status. Leave tunnel creation, removal and upstream filtering to its owner.
2. **Router port forwarding** preserves an available assigned UDP port end to end. Show the proposed WAN address and the reachable LAN address of the relay host on node 1. Check the route to that host, including the Windows boundary on WSL and the relay placement on multi-node sites. Allow correction or reselection when discovery is unreliable, including double NAT and CGNAT. Never map a WSL guest or remote game node by assumption. Require a separate off-LAN test for reachability.
3. **Server only** uses a local or explicit address and assigned game port. Skip tunnel, public address and gateway discovery, router changes and forwarding guidance. Report only server details and status. Existing exposure can persist.

Only router mode may offer UPnP IGD. Never enable it. Follow the [operator consent and deletion rules](cli/SPEC.md#gateway-consent). For a managed listener, verify application of the initial policy before creating a mapping. Never forward management, checker, RCON or Kubernetes ports.

For [#174](https://github.com/astroneer-cluster/astroneeer-cluster/issues/174), ask for the forwarding method separately on each new native Ubuntu router assignment. Default to UPnP and never switch methods after failed discovery. In manual mode the operator confirms that the advertised public IPv4 matches the router WAN page. Reject conflicting observations, verify the same physical LAN and reply path, and require the same explicit two-source ACL approval before enrollment. Preserve the method on reruns and show the exact UDP rule to create or remove. Only the operator changes manual mappings. Report external access as unverified.

For [#172](https://github.com/astroneer-cluster/astroneeer-cluster/issues/172), use the unique IGD description on the selected gateway even if other hosts advertise devices. Require the selected IGD control URL on that same gateway. Use the directly connected kernel prefix for the LAN allowlist when DHCP also installs a host route to that gateway. Reject conflicting gateway or prefix evidence before enrollment.

For [#166](https://github.com/astroneer-cluster/astroneeer-cluster/issues/166), a new managed router-mode server on native single-node Ubuntu uses the WAN IPv4 reported by the verified gateway and the directly connected prefix of the relay host's LAN interface. Show the device, gateway, LAN address, prefix and WAN address. Never guess a subnet or use a VPN route. Ask the operator to confirm that they verified original sources and reply routing, and to allow just this WAN `/32` and LAN prefix. Describe shared addresses and address translation before consent. Seed both entries together in the create-only revision 1 ConfigMap while the relay is stopped. Recheck the route and verify the complete applied allowlist via authenticated HTTPS before starting the game or offering UPnP. Failed discovery, unsupported paths, refusal, stale information and missing acknowledgements must prevent initial startup and mapping. Never fall back to open access. Report the HTTPS recovery command.

On setup reruns, show the current policy and never replace existing operator entries. Refresh discovery only after explicitly asking to change the seed entries, then preview the full resulting policy. Keep the mapped UDP port scoped to one verified relay host address. Treat a public endpoint lookup as an advertised address, not proof of forwarding or external reachability. Verify LAN and off-LAN joins separately. When the gateway hairpins or otherwise rewrites source addresses, the router ACL cannot use the pre-translation LAN prefix as a reliable source rule. Detect this through the supported source-preserving path or report the limitation and require a reviewed upstream filter or a different connection method.

The relay can enforce per-source rules only where it observes the original address. Verify this with two distinguishable external clients and replies from the correct port through direct DNAT or a source-preserving VPS with a working return route. Test LAN hairpin separately. A shared NAT address represents all users behind it. Require filtering before translation on SNAT, rewritten hairpin or Playit paths. Report these paths as unsupported for per-player IP control. Never enroll a proxy as a substitute. Audit additive NetworkPolicies and every alternate path to the game. Scope edge rules to the correct ports and peers. Remove overlapping broad grants when using edge restrictions. A stricter edge filter can still block admitted packets. Report such limits separately and never infer external reachability from an ACL acknowledgement.

### IP ACL management

The [API](https://github.com/astroneer-cluster/astro-api/blob/main/docs/SPEC.md) authenticates exactly one bearer credential, resolves a static registration and requires `operate` even for reads. It maps `/api/{server}/ip-acl` to `/servers/{id}/ip-acl` on the [router control](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md) mTLS connection on 8443. Keep the same method and suffix. Supply only trusted [delegation headers](#management-transport), typed arguments and mutation preconditions. Reject caller overrides. Never forward a bearer token, query Kubernetes from this API handler, consult the checker or change game state. Set `Cache-Control: no-store` on all responses. Keep source addresses, bodies, keys and credentials out of ordinary logs and metrics.

| Method and suffix relative to either base | Request |
| --- | --- |
| `GET` | No body. Also used for polling. |
| `POST /entries` | `{"cidr":"203.0.113.7","expires_at":"2030-01-02T00:00:00Z"}` |
| `DELETE /entries/{entry_id}` | No body. Remove only this entry. |
| `PUT /mode` | `{"mode":"allowlist"}` or `{"mode":"open"}`. Preserve entries. |

Reject query strings. Require `application/json` with optional UTF-8 charset and strict JSON objects without extra or duplicate fields for POST and PUT. Limit requests to 4096 bytes and responses to 64 KiB. Use canonical lowercase hyphenated UUIDs for the binding and stable entry IDs. Parse dotted-decimal IPv4 with an optional decimal prefix 1–32, without leading zeroes or whitespace. Treat a bare address as /32, mask host bits and return network CIDR. Reject IPv6 and /0. Allow overlap between distinct networks. Accept at most 256 unique normalized networks. Omitted or null expiry means permanent. Otherwise require a future UTC timestamp in `YYYY-MM-DDTHH:MM:SSZ` on new additions. Router control checks expiry. An entry stops granting access at that instant, without changing revision. Keep expired rows visible and counted until removed.

For every mutation require one [lifecycle-format](#single-controller-lifecycle) `Idempotency-Key` and one `If-Match` value constructed from the last read of the desired policy. Include the double quotes. For example, to add a permanent host after reading revision 6 of the fixture binding, send these headers and body over authenticated HTTPS.

```http
POST /api/factory/ip-acl/entries HTTP/1.1
Host: astro.example.test
Authorization: Bearer <token>
Content-Type: application/json
Idempotency-Key: fixture-add
If-Match: "11111111-1111-4111-8111-111111111111:6"

{"cidr":"203.0.113.7"}
```

GET returns 200. A durable mutation returns 200 when applied or 202 while pending or failed. Poll the same base resource, without an operation ID. Every success has the same shape.

```json
{
  "server_id": "factory",
  "binding_id": "11111111-1111-4111-8111-111111111111",
  "listener_port": 8777,
  "mode": "allowlist",
  "entries": [
    {"entry_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "cidr": "203.0.113.7/32", "expires_at": null}
  ],
  "desired_revision": 7,
  "applied_revision": null,
  "status": "pending"
}
```

Only `applied` has an `applied_revision`, equal to the desired revision. Null means current enforcement is unconfirmed. Report `pending` for incomplete acknowledgements and `failed` after 15 seconds of observed incomplete coverage of this revision. Reset the interval on full coverage, revision change or controller restart. For a registered legacy or rewritten path return `unsupported`, its ID and listener port, empty entries and null binding, mode and revisions. Reject writes. Return no ETag for this changing observation. Validate response identity, fields and status before reporting success.

Return only `{"code":"…"}` on errors.

| HTTP | Code |
| --- | --- |
| 400 | `invalid_acl_request` for input or malformed precondition, `invalid_idempotency_key` for missing or invalid key |
| 401, 403 | `unauthenticated` with bearer challenge, `forbidden` for inadequate delegation or grant |
| 404 | `not_found` for missing static registration or entry |
| 405 | `method_not_allowed` with the allowed method in `Allow` |
| 409 | `acl_conflict` for duplicate network or full policy, `idempotency_conflict` for changed input, `acl_unsupported` for unsupported writes |
| 412, 428 | `stale_revision` for a different binding or revision, `precondition_required` for missing If-Match |
| 413, 503 | `payload_too_large`, `upstream_unavailable` for storage, replay capacity, timeout, failed trust or invalid response |

### Policy storage and delivery

For [#155](https://github.com/astroneer-cluster/astroneeer-cluster/issues/155), set `ROUTER_STATIC_IP_ACL_ENABLED=true` on control and relay. Require `ip_acl_path` on every static registry row. Use `managed` with a fresh `ip_acl_binding_id` for each source-preserving assignment, `upstream` for rewritten paths or `legacy` for explicit unmanaged open compatibility. Reject missing or inconsistent configuration. Never interpret a lost policy as a legacy listener. Keep old unconfigured deployments compatible.

Precreate one protected ConfigMap `astro-router-acl-{id}` in `astro-router` for each managed assignment. Seed `data["acl.json"]` with the response's server, binding, listener, mode, entries and desired revision, plus `replays: []`. Omit status and applied revision. Start at revision 1. Control alone gets `get` and `update` by resource name. Use a conditional `resourceVersion` update for both policy and replay records, preserving unrelated metadata and keys. Increment once per change up to 9007199254740991. Never wrap. A same-mode PUT records the retry without incrementing. Ignore installer defaults on rerun. Keep live state outside apply and pruning. Missing, corrupt or mismatched data blocks use of that assignment.

For 24 hours remember up to 512 successful mutations per binding keyed by verified actor and key. Compare method, canonical target, normalized input and original precondition before revalidating expiry or checking for a removed entry. A matching retry returns the current view only at the recorded result revision. A later revision yields 412. A different request using the key yields 409. Refuse new writes if the replay window is full. Reread after storage conflicts and ambiguous writes. Never rebase a mutation silently.

Use the [relay mTLS identity](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md#single-node-route-delivery) on private TCP 8445 independently of dynamic routes and statistics. Allow only relay Pods, issue a dedicated client certificate, verify Service DNS and use the downward API for Pod name and UID. Control needs namespaced Pod `get`. Verify the live UID, peer IP, relay label, ServiceAccount, node placement against `ROUTER_SINGLE_NODE_HOSTNAME` and matching UDP host and container ports. Use one Recreate replica pinned to node 1 for this static profile. Keep the relay free of Kubernetes credentials. A ready Service endpoint alone cannot prove host port coverage.

1. Fetch `GET /internal/relay/ip-acls` with a five-second timeout. Return `snapshot_id`, one-use `receipt`, `ttl_ms` of 15000 and a complete `policies` array. Each policy carries `server_id`, `binding_id`, `listener_port`, `game_service_port`, `endpoint`, `mode`, `entries` and `desired_revision`. Match the approved route exactly. Omit unavailable policies to withdraw those listeners. Reject stale or malformed snapshots. Renew before expiry. Count the lease from before the request using monotonic time. On a transient outage retain at most the unexpired lease.
2. For managed listeners deny on cold start, withdrawal, invalid data or expiry, including cached open mode. Within a valid lease, `open` admits any source. In `allowlist`, require at least one live matching entry. An empty list admits nobody. Test each datagram before flow lookup, allocation or forwarding, including startup traffic. Recheck queued sends and replies. Invalidate revoked flows, discard queues, stop workers and release permits before acknowledging. Expire grants locally even without refresh. Preserve unrelated worlds and still-authorized flows.
3. Send `POST /internal/relay/ip-acls/{snapshot_id}/ack` with `{"receipt":"<receipt>"}` after application. Accept once with 204 for that authenticated instance, current snapshot and unexpired receipt. Bound ACK freshness by the lease minus request timeout. Require fresh coverage from every eligible serving instance and at least one ready relay. Invalidate on replacement, lost coverage or controller restart. Wait out old 15-second leases on controller restart or relay identity change before reporting applied. No stale receipt can restore coverage.

Preview and confirm new restricted listeners explicitly. Seed an empty allowlist, fence exposure until the first application and use [astroctl](cli/SPEC.md#game-ip-access) to admit the intended sources. Preserve existing open installations on upgrade. During migration or rollback, fence ingress and drain incompatible relays before changing binaries or bindings. Restore verified state with compatible binaries or leave the listener closed. Before deletion or port reuse, withdraw access, drain the old route and leases, retire its binding and verify ownership before cleanup. Never import a previous server's grants.

The single-node Ubuntu installer enables the static ACL profile for a new router-mode server and preserves enrollment on reruns. On both runs, use the installer’s reviewed ACL-compatible API and router image digests by default. Operators can override the pair with `ACL_API_DIGEST` and `ACL_ROUTER_DIGEST` together. Reject a partial, empty or malformed pair before gateway discovery. Require a compatible CLI and verify the router image capability before deployment. New router assignments require `managed` and explicit source and return-path confirmation. A previously open direct listener keeps `legacy` unless explicitly migrated. Use `upstream` for Playit and independently filtered paths. Keep new server-only rows outside gateway discovery. The installation preview must show each assignment and the initial allowlist before confirmation.

Persist the confirmed choices privately by server ID, outside `servers.env`. Verify the live registry, protected policy and binding before reuse. Refuse missing state, stale ownership and implicit downgrades. Keep a retirement record separate from active grants. An optional `SERVER_n_EDGE_CIDR` constrains just that direct listener to one IPv4 network. Remove the unused game ingress proxy grant. Reject overlapping grants outside the installer and do not relax a saved restriction on reinstall. The relay remains authoritative for player decisions within that network. Verify the exact applied revision on HTTPS before offering forwarding. Report unsupported and narrower edge access separately.

For recovery leave the relay at zero replicas while restoring the original assignment and verified state. Reapply with the last compatible digests. Do not run a pre-ACL installer or apply an older overlay to a restricted cluster. To restore open access deliberately, use the authenticated mode command on that binding and confirm application. Keep the controller and HTTPS recovery path available while worlds are stopped.

Use the [two-world vectors](../scripts/k3s/fixtures/ip-acl.json) as independent scenarios under a fixed clock. Verify both API-to-CLI and CLI-to-API edits, denied viewer and cross-world operations, restart recovery, partial delivery and revocation in both directions. Correlate aggregate relay counters with zero unauthorized backend packets and zero replies after enforced revocation.

### Restricted game egress

Apply this independent opt-in control to the entire static direct game Pod. The [runtime SPEC](https://github.com/astroneer-cluster/astro-game-server/blob/main/docs/SPEC.md) and [traffic inventory](https://github.com/astroneer-cluster/astro-game-server/issues/14) supply the evidence for [#153](https://github.com/astroneer-cluster/astroneeer-cluster/issues/153). These requirements do not establish a complete runtime allowlist.

| Phase and origin | Required path and enforcement |
| --- | --- |
| Installation and updates | Only a separate preparation workload may contact the approved Steam download and version services. Verify and publish an immutable [build](#shared-steam-builds-on-static-multi-node-k3s) without world credentials. Init containers share game Pod networking and receive no download exception. |
| Cold and warm launch | Mount the verified build read-only with a private writable Saved mount. Use offline `preflight`, then `start` with `AutoUpdateServer=false` and a configured address. Fail invalid builds before settings changes or downloads. Preserve standalone `serve` behavior. |
| Name resolution | Permit only scoped UDP and TCP 53 to an approved filtering resolver. Limit names, validate address changes and expire old grants. Deny direct external DNS. |
| Launcher and Windows server | Launcher health, login and lobby checks need `5ea1.playfabapi.com` on TCP 443. Verify startup fails without it. Measure game login, refresh, Steam join and reconnect independently. Authorize only confirmed destinations and protocols through a policy engine or mediated egress that checks the destination identity and prevents bypass, including shared hosts. No general HTTPS exception. |
| Gameplay, save and stop | Permit stateful replies to admitted relay UDP and private checker mTLS requests. Keep RCON on loopback and saves on the world PVC. Check reconnect, last saved change and restart independently. |
| Optional features | Disable public IP lookup, diagnostic services, webhooks and status posts by default. Require separate approval and narrowly scoped policy for each destination. |
| Other outbound traffic | Default deny. Exercise other worlds, management and Kubernetes Services, node addresses, LAN, metadata, arbitrary Internet and alternate resolvers with controlled endpoints. Include IPv6 or prove it disabled. |

Enforce Pod isolation with egress NetworkPolicy and audit all additive grants and Service translations. Standard NetworkPolicy cannot filter hostnames or isolate same-Pod containers. Require independently verified host or dataplane controls for local node and host-network paths. Include every eligible node, both IP families and the game and checker together in the trust boundary. Stop strict setup before exposing or starting a world if any required control, runtime measurement or negative test is missing.

Stage with synthetic data and a stopped, backed-up world. Verify controls before scale-up and before switching another world. On failure, stop, retain claims and restore the previous verified build and restrictive rules together. Require explicit operator approval to relax protection. For [#156](https://github.com/astroneer-cluster/astroneeer-cluster/issues/156), record sanitized image references, policy versions, probe counters, save integrity and rollback. Distinguish mocks, rendered resources, effective K3s denials, external UDP and real Steam sessions.

#### Isolated static direct trial

Use the [restricted egress workflow](../scripts/k3s/README.md#restricted-game-egress) on a disposable IPv4 K3s site with private Pod, Service and node ranges. Select a prepared build first. Opt in one stopped world at a time. The first init container installs an inet output filter in the private Pod network namespace before any workload or storage init runs. Allow loopback, tracked replies and only the DNS and HTTPS ports of a dedicated ClusterIP. Drop other IPv4 and IPv6 traffic, including node-local traffic, before host routing or Service translation. Reject host networking, extra capabilities in workloads and extra egress grants. Require working kernel filtering and positive and negative startup probes on every Pod creation. Retain the filter during build rollback.

The trusted intermediary answers only for `5ea1.playfabapi.com` with its own ClusterIP. It terminates TLS with a trial-specific certificate, checks SNI, authority, method and path, and originates a fresh TLS connection to the fixed PlayFab name per request. Resolve again for each request, reject non-public answers and verify the upstream certificate. Limit requests to the health check and PlayFab client operations. Pass only game protocol headers. Keep credentials, payloads and request paths out of logs. Only the intermediary holds the server key. Give the game the public trial CA through its private mount. Keep this trust out of the node and other Pods.

This trial requires explicit review of the TLS intermediary and its exposure to game credentials. Confirm the Wine client's trust behavior, observed operations, registration refresh, two-world isolation and real Steam entry before a wider rollout. Stop on a refused request or an incompatible client and collect sanitized evidence. Keep direct and Playit installations outside the trial on their existing templates.

## Dynamic Server Provisioning

The opt-in single-node K3s profiles use separate Direct v1 or Playit v2 pools. See the [provider and recovery contract](guides/provisioning.md). `astro-api` directly creates the game workload through the Kubernetes API. `astro-router control` remains responsible for route installation, first start, and later scaling. Provisioning is off by default. Production use waits for the open checks in [#8](https://github.com/astroneer-cluster/astroneeer-cluster/issues/8).

### Request and Durable State

- Accept `POST /api/servers` with `{"server_id":"factory"}`, a required `Idempotency-Key`, and the cluster-level `servers:create` permission. The server ID is a lowercase DNS label of 1–40 characters that starts with a letter and ends with an alphanumeric character. Reserve `servers` for collection routes. Check CSRF on cookie-authenticated requests. Reject unknown fields, including workload specs and addresses. [Kubernetes object names](https://kubernetes.io/docs/concepts/overview/working-with-objects/names/#rfc-1035-label-names)
- Create a namespaced `AstroneerServer` resource in `astro-servers` with `metadata.name` equal to the server ID and API version `games.astroneer-cluster.github.io/v1alpha1`. Use a structural CRD schema with a `/status` subresource. Persist the authenticated creator, request key digest, immutable template revision, operation ID, and acceptance timestamp with the initial create. Persist the stage, deadline, assigned route, and result in status. The resource is the durable registration and create operation. Use one Kubernetes create to arbitrate concurrent requests for the same server ID. [Kubernetes custom resources](https://kubernetes.io/docs/concepts/extend-kubernetes/api-extension/custom-resources/)
- Seed the endpoint inventory with legacy assignments before enabling provisioning, and exclude all legacy IDs from create requests. Register any subsequent server through the same registry and slot reservation workflow. Reconcile each named resource by checking its server registration UID and expected fields. If an unrelated object already has the name, record the conflict and leave the object untouched.
- Return `202 Accepted` once the registration is durable and set `Location` to `/api/{server}/operations/{id}`. The create operation uses an `api-<UUID>` ID. The same authenticated principal, server ID, and idempotency key return the original operation, with `202` while active and `200` after completion. A different create for that ID returns `409 Conflict`. The creator with current create permission can poll their own operation before the checker starts. Other callers need per-server view permission and operation authorization.
- Expose `pending`, `running`, `succeeded`, or `failed`, with the current stage and a stable error code on terminal failure. Use `no_ingress_slot`, `resource_conflict`, `admission_denied`, `route_rejected`, or `provisioning_timeout` when the corresponding condition prevents completion. Block ordinary start and stop requests with `409` until initial provisioning succeeds. Polling reads the operation from `astro-api` even during a checker outage.

### AstroneerServer v1alpha1

Install the namespaced `astroneerservers.games.astroneer-cluster.github.io` CRD separately from the static overlays. Use `games.astroneer-cluster.github.io/v1alpha1` and kind `AstroneerServer`. Consumers require namespace `astro-servers`, a nonempty Kubernetes-assigned `metadata.uid` and `metadata.name` equal to `spec.serverId`. Bind dependent resources and reservations to that UID.

All six `spec` fields are required immutable strings.

| Field | Value |
| --- | --- |
| `serverId` | The server ID from the create request, excluding `servers`. |
| `creator` | Authenticated actor, 1–128 ASCII letters, digits or characters from `._:@-`. |
| `idempotencyKeyDigest` | SHA-256 of the exact request key bytes, encoded as 64 lowercase hexadecimal characters. |
| `templateRevision` | Approved deployment template revision, using the same alphabet and length as `creator`. |
| `operationId` | `api-` followed by a canonical lowercase UUID. |
| `acceptedAt` | RFC 3339 timestamp for the accepted request. |

Create the registration without `status`. The API server owns the UID, and status writers use the `/status` subresource with the current resource version. Absent status means `pending` at `reserve_endpoint`. Omit optional fields when unavailable. A persisted status requires `state`, `stage` and an RFC 3339 `deadline`.

| Status field | Value |
| --- | --- |
| `state` | `pending`, `running`, `succeeded` or `failed`. |
| `stage` | `reserve_endpoint`, `prepare_resources`, `install_route` or `start_server`. |
| `endpoint` | Once reserved, an object containing `ipv4` as a canonical IPv4 string and `port` as an integer from 1 through 65535. The reservation contract fixes v1 ports at `8777`. Keep internal slot and listener details in the reservation ConfigMap. |
| `routeRevision` | A nonempty string identifying the assigned route. |
| `startupOperationId` | Optional internal `router-<uuid>` of the first durable start. Preserve this association across retries at `start_server`. |
| `resourcesPrepared` | Boolean, defaults to false. Set true only after resource verification with an endpoint and route revision. |
| `errorCode` | One of the stable provisioning errors listed above. Required only on failure and forbidden otherwise. |
| `externalJoin` | `unverified` by default. Record `verified` only after a real join. |

Require a prepared route for `install_route` and `start_server`, and allow success only at `start_server`. Verify schema rejection of invalid identities and state, preservation of immutable spec on status updates and separation of ordinary writes from status writes on isolated K3s.

### Endpoint reservation inventory v1

Before enabling provisioning, precreate the `astro-route-reservations` ConfigMap in `astro-servers`. Its `data["reservations.json"]` string contains one UTF-8 JSON object with integer `version: 1` and a `slots` array. The [synthetic inventory](../scripts/k3s/fixtures/reservations.json) shows the decoded value. It uses documentation addresses and a synthetic registration UID. Keep test data outside deployed overlays.

| Slot field | Contract |
| --- | --- |
| `id` | Unique, immutable slot name using the server ID syntax. Infrastructure maps this ID to an approved ingress Service in `astro-router`. |
| `ipv4`, `port` | Unique client-facing IPv4 in canonical dotted decimal and integer UDP port `8777`. |
| `listenerPort` | Unique private UDP port on the relay targeted by this ingress. |
| `gameServicePort` | UDP port on `{serverId}-game.astro-servers.svc`. Different Services can reuse a port. The Service targets Pod UDP `8777` even if its own port differs. Existing static routes use Service port `8777`. |
| `advertisedIpv4` | Exactly `ipv4`. Advertise this address and port `8777` through PlayFab. |
| `owner` | Omit for a free slot. A static assignment has `kind: "legacy"` and the registered `serverId`. A dynamic assignment has `kind: "registration"`, `serverId` and `uid` matching the registration name and Kubernetes UID. |

Require all fields except `owner`. Ports are integers from 1 through 65535. Validate server IDs by the registration rules and UIDs as nonempty strings without CR or LF. Each server ID occurs at most once across both kinds and each UID occurs at most once. Fail closed on missing inventory, unsupported versions, unknown fields, nulls, invalid values or collisions. Never treat unreadable inventory as free capacity. Router control reads the inventory and independently checks the approved ingress, Service selectors and actual port mappings before installing a route.

#### Installation and reconciliation

1. Seed all legacy assignments from the static registry before enabling writes. Check that every static ID, address and listener agrees with its legacy slot. Version 1 requires a distinct IPv4 per slot. Resolve shared-IP legacy layouts before enabling this pool.
2. The installer may append approved, prewired slots using the current ConfigMap `metadata.resourceVersion`. A repeated installation preserves all slots and owners. Reject conflicting definitions or missing legacy assignments. Keep the live map outside application apply and pruning. To upgrade formats, deploy readers for both versions first, quiesce writers, migrate conditionally with all bindings intact, verify, then resume compatible writers.
3. At `reserve_endpoint`, `astro-api` reads and validates the full inventory. Reuse an exact matching registration UID and server ID even when the pool is full. A conflicting owner yields `resource_conflict`. Otherwise assign the lowest eligible free `id` in ASCII order. For full reconciliation require a nonempty approved pool, either `provisioning.direct_slots` for v1 or `provisioning.playit_slots` for v2, never both. Retain the existing v1 reservation-only mode when neither list is supplied. Change only that slot's owner in one ConfigMap update conditional on the observed `metadata.resourceVersion`. Only a valid inventory with no matching owner and no eligible free slot yields `no_ingress_slot` before workload creation.
4. Preserve ConfigMap metadata and unrelated data keys on every conditional update. On an update conflict or an ambiguous response, reread and repeat the ownership check within the operation deadline. Confirm the durable assignment before updating registration status through its own versioned write. Later stages require that same binding. A failed operation retains it. Releasing or moving an assignment requires a separate operator procedure.

#### Rust game provisioning revisions

For [#49](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49), use `direct-v1-single-5`, `playit-v2-5` and the disabled `direct-v1-multi-5` preview on fresh sites. Pin both game containers to [v0.1.1](https://github.com/astroneer-cluster/astro-game-server/releases/tag/v0.1.1) at `ghcr.io/astroneer-cluster/astroneer-game-server@sha256:55a59f443cb8d54662f521f878364bf7031758b1a105d8dc1e06caeed7fe1144`. After storage initialization, run the Rust launcher’s `configure --initialize-rcon` on the saved WindowsServer directory with the assigned public IP and game port. Preserve an existing password. Use the image default `serve` as PID 1 with managed settings and SIGTERM within 120 seconds. Omit the legacy launcher override, Node initializer, Deno staging and stop hook.

Keep the five resources, UID labels, checker, UDP mapping, PVC identity and retention. The API and webhook must use the same immutable template. Reject mismatched revisions and altered workloads on creation and scale. Keep multi-node scale-up denied. Preserve the original API and admission bundles on sites with earlier registrations. Each deployment supports one revision. Roll back an unused site by restoring the previous matched bundle with writers stopped. A site with registrations needs a separate verified migration.

Verify all three renders, both providers’ admission and rejection of mixed revisions, and the original bundles against their registrations. In isolation verify checker readiness, external Steam entry, a clean exit and saved progress on the same PVC after restart and Pod replacement. Record runtime results separately from render and admission checks.

#### Direct v1 workload and origin binding

Keep the public, advertised and game Pod UDP ports at `8777`. In the template bundle `${PORT}` and `${PORT_TEXT}` carry this port as an integer and string respectively. Expand a whole `${GAME_SERVICE_PORT}` value as the integer `gameServicePort`. Route to this Service port and target the Pod's named `game` port. Use the same substitution rules in admission and the API.

Use `ROUTER_DYNAMIC_ORIGINS_FILE` to associate each approved Direct slot with its `slot_id`, `service`, numeric `port` of 8777 and `direct_ipv4` equal to the reserved unicast IPv4 address. Exclude loopback, unspecified, multicast and broadcast addresses. Include `direct_ipv4` only on Direct routes in the relay snapshot. Upgrade relays before enabling Direct on control. Require one separately provisioned ingress mapping per address to that private Service. Verify its numeric UDP target against the slot's `listenerPort`. An origin without `direct_ipv4` is eligible only for a matching v2 Playit slot. Reject cross-provider allocations and keep versioned revisions unchanged. Require all the same ownership, endpoint coverage, acknowledgement, startup and retention checks for both providers.

Test the [v1 vector](../scripts/k3s/fixtures/reservations.json) with listeners 18779 and 18780, Service ports 8778 and 8777 and separate private origins. Verify wrong addresses, altered port mappings, inventory version changes and previous-owner reuse fail closed. Render the single-node `local-path` profile and a disabled multi-node `astro-worlds` CSI profile. The latter requires independent fencing and storage evidence before any scale-up. Keep existing local-path checks in control and deny dynamic scale-up through admission for the unsupported CSI profile.

#### Route revision

For a registration-owned slot, join these nine strings in order with one LF byte between fields and no trailing LF. Encode as UTF-8 and use canonical unsigned decimal for ports.

```text
v1
owner.uid
owner.serverId
id
ipv4
port
listenerPort
gameServicePort
advertisedIpv4
```

Prefix the lowercase SHA-256 hex digest with `sha256:`. The API records this value in `status.routeRevision`. Router control recomputes it and requires equality before accepting the route. Replacing the owner or changing any mapping invalidates the old revision. Other slots, list order, JSON formatting and ConfigMap resource versions have no effect.

For `slot-03` in the fixture, the [sample registration](../scripts/k3s/fixtures/registration.json) with the synthetic UID yields `sha256:4f869d4f472e11047c633097472045c06dc51379a006ed8e6d6c83abffbf7171`. Run `npm test` from the cluster checkout to check the vector, both legacy routes and the last free slot. Integration tests must race two registrations for that slot and recover a successful reservation whose status write was lost.

The profiles in [provisioning](guides/provisioning.md) implement these contracts. They stay disabled until the open checks in [#8](https://github.com/astroneer-cluster/astroneeer-cluster/issues/8) pass.

[Endpoint reservation inventory v2](design/playit-endpoint-v2.md) defines the compatible reader and gated writer contract for Playit and other ingress with explicit ports. Allocation stays disabled by default.

### Provisioning Sequence

| Stage | Completion condition |
| --- | --- |
| `reserve_endpoint` | Select a configured slot using the active inventory version. v1 requires a distinct ingress IPv4 address on UDP `8777`. v2 Playit uses the allocated UDP port for every hop. Record the slot against the registration UID in the precreated `astro-route-reservations` ConfigMap in `astro-servers`. Update with `resourceVersion` and retry conflicting updates after reading current reservations. Enforce one slot per registration and one registration per slot in the same update. Legacy registrations reserve their slots in the same inventory. [Kubernetes resource version and updates](https://kubernetes.io/docs/reference/using-api/api-concepts/#updates-to-existing-resources) |
| `prepare_resources` | Create or verify the server-specific resources listed below. Record the assigned slot and a stable `routeRevision` in the registration status. Set `resourcesPrepared` once the resources have been verified. |
| `install_route` | The router reads the prepared registration and verifies the reservation and upstream Service. Wait for `GET /servers/{id}` to return `route.state=installed` and the matching `route.revision`. The relay can send UDP only to that server. |
| `start_server` | Submit `POST /servers/{id}/start` to router control with `route_revision` in the JSON request and a stable idempotency key derived from the provisioning operation. The router scales to one replica and completes startup after a fresh checker response for that Pod confirms the UDP binding, RCON response, and loaded world. Poll the router's `GET /operations/{id}` and mark provisioning succeeded once startup succeeds and the route is still installed. |

Infrastructure prepares the public mappings and private relay listeners in advance. The provisioning API fills available slots without modifying the load balancer or creating tunnels. If all slots are assigned, fail with `no_ingress_slot` without creating game resources. The game's advertised IPv4 address and UDP port must match the assigned client-facing endpoint. Return that address and port in the operation. Track external client joins separately and report `external_join=unverified` until a real join is verified. [Game routing design](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/design/server-addresses.md#selecting-a-server-on-the-same-game-port)

### Resources in astro-servers

| Resource | Contract |
| --- | --- |
| StatefulSet `{server}` | Create at zero replicas. Use exactly one game container and one `astro-checker` sidecar per running Pod. Use immutable selectors with the registration UID and server ID. Set `CHECKER_SERVER_ID` to the server ID. The game reads and writes its own `Astro/Saved` directory. The checker reads the relevant INI files and queries RCON over Pod loopback at `127.0.0.1:1234`. |
| Headless Service `{server}-pods` | Defines the StatefulSet's Pod network identity through `spec.serviceName`. |
| ClusterIP Service `{server}-game` | Exposes UDP `gameServicePort` and forwards to the named `game` Pod port, UDP `8777` for v1 and `gamePodPort` for v2. Only the relay can access it. Set `publishNotReadyAddresses: true` so that launcher network checks can reach the assigned Pod before world readiness. The API and router determine readiness from checker observations. |
| ClusterIP Service `{server}-checker` | Exposes authenticated internal HTTP to `astro-api` and read-only health to the router controller. Use checker listener availability for Pod readiness so `/status` is observable while the world loads. The checker reports world readiness separately from the listener probe. |
| PVC `saved-{server}-0` | Create from the StatefulSet's `saved` volume claim template when its first Pod is created. Label the claim template with the registration UID. Before scaling up, check any existing claim for that name and require the same registration UID. Use the overlay's allowed StorageClass. Set `whenScaled` and `whenDeleted` to `Retain` so the world, settings, and backups survive stop, Pod replacement, and failed provisioning. |
| ConfigMap `{server}-config` | Records allowlisted nonsecret settings, including the advertised address and game port. Bootstrap missing settings without resetting an existing world. Keep the generated RCON password per server in its persistent settings and out of the operation response and logs. |

Use the StatefulSet to enforce a single game Pod per server. Single-node K3s uses persistent local storage with node affinity. Multi-node clusters use a portable replicated CSI volume and must fence a previous writer before reattachment. The provisioning contract is the same across overlays. [Kubernetes StatefulSets and storage](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/) · [Kubernetes Services](https://kubernetes.io/docs/reference/kubernetes-api/core/service-v1/) · [Multi-node operations](design/kubernetes-multinode.md#world-storage)

### Dynamic workload identity and route preflight

Use these rules for new registrations. Keep static registrations on the existing deployment path. The [Direct v1](#endpoint-reservation-inventory-v1) or [Playit v2 inventory](design/playit-endpoint-v2.md) supplies the slot endpoints. Its registration owner must match both the current registration UID and server ID. A different UID with the same name is a different registration.

Use exactly the following selector entries on `StatefulSet.spec.selector.matchLabels` and on the three world Services in `astro-servers`. Omit match expressions. Include these labels on each resource's metadata, the Pod template, the `saved` claim template, the resulting PVC and the server ConfigMap. Extra descriptive labels are allowed outside selectors.

| Label | Required value |
| --- | --- |
| `app.kubernetes.io/name` | `astroneer-game` |
| `app.kubernetes.io/instance` | `spec.serverId` of the registration |
| `games.astroneer-cluster.github.io/registration-uid` | `metadata.uid` of the registration |

Treat the labels as required evidence and compare the actual template and immutable fields before reuse. Never adopt, relabel or overwrite an unrelated object. Avoid garbage collection links from the registration to retained resources. Reserve these labels and the ability to create matching Pods through admission and scoped permissions before enabling workload creation.

- Create `{server}` at zero replicas, with `spec.serviceName={server}-pods`, one `game` container with named UDP port `game` and one `checker` container identifying the same server via `CHECKER_SERVER_ID` (literal ID or field reference to `metadata.labels['app.kubernetes.io/instance']`). Keep the `saved` claim template and both retention settings. A new registration need not have a game Pod, game endpoint or PVC before initial scale-up. Verify any existing claim before scale-up and bind subsequent checks to the claim UID once created.
- Keep `{server}-pods` headless. The other two Services are private IPv4 ClusterIP Services. `{server}-game` exposes exactly one UDP port named `game` targeting `game`, with `publishNotReadyAddresses: true`. `{server}-checker` exposes TCP `8443` named `health` and TCP `8444` named `management`, both targeting the matching named checker ports. Never publish RCON. Reject external IPs, NodePorts, external names and unapproved ports.
- At reservation confirmation, the API writes `running/prepare_resources` with `resourcesPrepared=false`, assigned endpoint and revision, the original deadline and `externalJoin=unverified`. Only after resource verification may the API set `running/install_route` and `resourcesPrepared=true` together. Use the status subresource with tests for both registration UID and current resource version. Reread after a conflict or lost response. Do not treat a reservation alone as prepared.
- For [router preflight](https://github.com/astroneer-cluster/astro-router/issues/7), require a nondeleting, prepared registration matching the approved provider in `running/install_route`, `running/start_server` or `succeeded/start_server`. Match the public endpoint and recomputed route revision to the same slot. Check the StatefulSet, game and checker Services and a separately approved origin Service name and port. Verify the origin in `astro-router` is a private IPv4 ClusterIP Service selecting exactly `app.kubernetes.io/name=astro-router-relay`. Keep `publishNotReadyAddresses` false on the origin. Use a UDP port named `game` on `8777` for Direct v1 or `originServicePort` for Playit v2, targeting numeric `listenerPort` for this single-slot profile.
- Read the complete IPv4 EndpointSlice set labeled `kubernetes.io/service-name` for this origin. Require `endpointslice.kubernetes.io/managed-by=endpointslice-controller.k8s.io`. Bind each slice to its current Service controller UID and match the named UDP port to `listenerPort`. Require at least one ready, nonterminating relay Pod with an unambiguous target reference including namespace, name and UID. Reject stale ownership, ambiguous targets, incomplete reads and changes across two observations within 15 seconds. This diagnostic neither installs a route nor authorizes scale. Require authenticated acknowledgements from all eligible relay Pods for the same revision before reporting `installed`.
- The [test-only resource snapshot](../scripts/k3s/fixtures/route-preflight.json) models `contract-test` at `192.0.2.3:35769` with no game Pod. These seven read responses exercise the router checks only. They omit unrelated Pod settings and use synthetic identities. Never apply the snapshot as manifests. Full workload admission, certificate issuance, storage checks and public traffic still need independent verification.

### Permissions and Admission

Create a Role and RoleBinding in `astro-servers` for ServiceAccount `astro-api` in namespace `astro-router`. Use separate ServiceAccounts for `astro-api`, router control, relay, and game Pods.

| Identity | Access needed for dynamic provisioning |
| --- | --- |
| `astro-api` | Create and read registrations, update their status, read and update the named reservations ConfigMap, and create and read the templated game StatefulSets, Services, and nonsecret ConfigMaps. Read Pods and PVCs to report progress. |
| `astro-router control` | Read registrations, reservations, Services, StatefulSets, Pods, and PVCs in `astro-servers`. Update the `statefulsets/scale` subresource for registered servers. Read the ingress Services and EndpointSlices in `astro-router` to verify relay coverage. Authenticate to the checker with read-only health access. |
| `astro-router relay` | Receive and acknowledge route updates through the internal router control API. Forward UDP only to its assigned game Services. |
| Game Pod | Mount its own PVC and use the pod-local RCON connection. Skip mounting a Kubernetes API token. |

The optional offline preflight command needs only namespaced `get` on the selected `AstroneerServer`, `astro-route-reservations` ConfigMap, StatefulSet and two non-headless world Services in `astro-servers`, plus `get` on the approved origin Service and `list` on EndpointSlices in `astro-router`. Restrict GETs by resource name. The Service label filter limits the query, while list permission covers the namespace. Keep the diagnostic identity separate from writers. Grant no Secret reads, scaling or other writes. The command and its tests install no RoleBindings and change nothing.

Enforce the approved game Pod template and Service types with fail-closed admission policy. Pin allowed images, constrain selectors and volumes, require the designated unprivileged ServiceAccount, and deny privileged containers, host namespaces, host paths, arbitrary Secret references, and public Services from the provisioning identity. Require zero replicas at creation and limit subsequent `scale` requests to zero or one replica. Apply namespace-scoped RBAC without `cluster-admin`, Secret access, or permission to remove PVCs or change RBAC. Apply NetworkPolicy default-deny ingress and allow only the required namespace, Pod, port, and protocol combinations. Keep RCON within Pod loopback. [Kubernetes workload creation permissions](https://kubernetes.io/docs/concepts/security/rbac-good-practices/#workload-creation) · [Validating Admission Policy](https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/) · [NetworkPolicy](https://kubernetes.io/docs/concepts/services-networking/network-policies/)

### Recovery and Acceptance

Resume active operations from cluster state after process restarts or ambiguous API responses. Use conditional writes for phase changes and re-read the resource after conflicts. Repeat create or read steps against the same names, reservation, and startup operation key. Use a bounded startup deadline that allows for Steam download, Wine initialization, and world loading. On terminal failure, record the stage and a stable error code, retain all created resources and reservations for operator recovery, and leave PVC cleanup to a separate administrative procedure. A replay returns the failed operation.

Before allowing registration deletion or ID reuse, enforce an operator-controlled deletion fence. Ordinary clients and provisioning workers must have no delete authority. A status UID check cannot make reservation and registration writes atomic across objects. Stop processing a deleting or replaced registration. A missing registration, failed write, timeout or UID mismatch leaves its slot occupied. Never reassign it automatically.

For an orphan investigation, freeze new requests and writers, drain in-flight retries and reread the registration, inventory and labeled resources. Record the old UID, endpoint, route revision and claim identity. Confirm the old world has stopped, fence any previous writer, preserve the PVC and backup, withdraw the route and verify relay and provider traffic has drained. Require separate operator authorization for release. Recheck ownership and use a conditional inventory update against the latest resource version before reopening allocation. Leave the slot occupied on any uncertainty. This procedure defines a future administrative gate and supplies no deletion or reclamation automation.

- Concurrent requests for one server create one registration, one StatefulSet, and at most one Pod. Concurrent requests for two servers compete safely for the last slot.
- Restart `astro-api` after each stage and after an ambiguous start response. Confirm that reconciliation reuses the same resources and never requests a duplicate start.
- Confirm fresh checker and installed route are both required. Exercise placement failure, a conflicting or unbound PVC, stale checker, route rejection, and exhausted slot capacity. Verify that a failed or stopped server never sends traffic to a different world.
- Verify the cross-namespace RoleBinding and admission denials on an isolated K3s cluster. Start and stop two servers and confirm PVC retention, routing on distinct public IPv4/UDP tuples (Direct v1 on different addresses at `8777/UDP`, Playit v2 on each assigned port), and access to the checker only through allowed internal callers. Verify PlayFab registration and external client joins independently. For multi-node recovery, confirm that the new Pod mounts the same PVC and retains the same route after failover.

### Individual server deletion ([#139](https://github.com/astroneer-cluster/astroneeer-cluster/issues/139))

The operator initiates deletion from a trusted local CLI with an explicit Kubernetes context and a separate confirmation for the selected server. Use the [operator contract](cli/SPEC.md#verified-server-deletion). Ordinary management clients, provisioning workers and controllers retain their existing permissions. Preview includes the impact on shared services and the identity of the world to be deleted.

For static servers, remove only the target entry from the registry and grants. Preserve other servers on a shared relay Service, including their exact ports. Reconcile installer state so a rerun cannot silently recreate the removed world. For API-created servers, fence all provisioning and lifecycle writers and withdraw the route before removing any owned object. Preserve the reservation and prevent ID reuse. Deletion gives no authority to reclaim an endpoint. Until an operator can establish and verify these conditions the CLI must refuse the operation.

Dynamic deletion requires the controller to report `skip-terminating-registrations/v1` through `astro-router capabilities` on every active control Pod. Without this capability the CLI refuses deletion. A terminating registration must be skipped before inspecting the removed resources so unrelated routes remain available. See [router issue #40](https://github.com/astroneer-cluster/astro-router/issues/40).

## Game Routing and Storage

- Select each game destination by the ingress `IP:port` or by the dedicated relay listener port to which the load balancer maps it. Distinct DNS names that resolve to the same IP and UDP port are indistinguishable. Each game Pod can keep its internal port at `8777/UDP` in its own network namespace.
- Each server's dedicated PVC holds the game's `Astro/Saved` directory. Worlds use separate volumes. Retain PVCs when scaling StatefulSets down and manage operator-initiated volume deletion and backups independently. `astroctl backup` copies a world to a file outside the cluster and `astroctl restore` replaces the saved games of a stopped server from it. [Contract](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/cli/SPEC.md#world-backups)
- Single-node K3s uses `local-path` for restarts on the same node. The Ubuntu installer creates new volumes in `~/.astroneer/storage` of the installing user. Existing volumes keep their folder. Multi-node clusters use movable, replicated CSI volumes. Fence writes from the previous game Pod before attaching the volume to another node. The deployed controller runs as one replica with the `Recreate` strategy. Lease election exists only as an isolated test on one node.

For the address model, see [server addresses](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/design/server-addresses.md). For several nodes, see the [multi-node design](design/kubernetes-multinode.md).

### Isolated relay replacement experiment

For [router #29](https://github.com/astroneer-cluster/astro-router/issues/29), test two replaceable UDP frontends and a single owner of the game-facing sockets. Keep this topology confined to a disposable cluster. Preserve the published listener and the game payload in both directions. Use the existing empty-world maintenance procedure for deployed sites.

Authenticate the internal link and bind each frontend to its live Pod UID. The controller grants one unique owner generation at a time. Renew every three seconds and stop forwarding at most ten seconds from the start of the last successful renewal. Both owner and frontend enforce the grant. If the controller loses its record of the grant, withhold a replacement until the full grant lifetime has elapsed. Fence the previous generation before admitting the next and never reuse a generation.

The owner resolves destinations from current controller authority, never from a frontend-supplied address. Bind each flow to the server ID, registration UID where applicable, listener, route revision and client IP and port. Use a strictly increasing return-path epoch per flow, granted by the owner during an authenticated handoff. Return replies only to that frontend through the original listener. Reject stale generations, delayed packets from retired epochs and unauthorized return paths.

Recheck the route, source policy and ownership before sending in either direction, including queued packets. Use the earliest monotonic deadline among the ownership grant, frontend authority, ACL and dynamic route. A failed refresh cannot extend any deadline. Discard the flow and its queue on revocation, expiry or a destination change. Enforce the [UDP contract](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md#udp-contract) at the owner. Allow 1024 flows in total, 128 per listener and 32 per source per listener. Expire after 60 seconds of bidirectional inactivity. Bound each flow to 128 KiB and 128 queued datagrams.

Replace a serving frontend and reverse the change under traffic from two worlds. In the controlled fixture, require all 480 exchanges per run with no duplicates. Record loss, longest gap, peer changes, response source and cross-world delivery for both directions. Require stable game-facing peers, correct reply sources, stale-route rejection and zero cross-world delivery. Test queue overflow and network isolation through grant expiry. Verify two Steam clients stay playable without manual reconnects, with fresh rosters and the same world identities. Test owner loss separately. Block forwarding until a new generation acquires exclusive authority and current routes. Record whether clients must reconnect.

To return to the deployed topology, stop new public ingress and confirm both worlds are empty. Revoke experimental authority and confirm expiry before restoring both relays. Verify current routes and bidirectional delivery from isolated test clients before reopening public ingress.

### Shared Steam builds on static multi-node K3s

The [operator workflow](../scripts/k3s/README.md#shared-steam-builds) is opt-in for static servers using the Rust game image. The operator supplies a Longhorn RWX claim and a dedicated SSD directory on each eligible node. The build key combines the numeric game version and the pinned Windows depot 728471 manifest for Steam app 728470. Distinct manifests may report the same version.

One installation Job per key writes to the shared claim. It locks, stages, validates and publishes an immutable directory. A failed download or interrupted copy must never expose a partial build. A cache init container reads the claim read-only and uses a per-key node-local lock to verify or populate the SSD copy. The game mounts only that verified directory read-only and uses the private writable Saved submount. It starts with automatic updates disabled. The checker receives only its existing mounts. No runtime container downloads a Steam build.

Switch one stopped static StatefulSet at a time. Require a completed matching Job, retained world claims, no remaining Pod or claim user, and an optimistic resource version guard. Preserve endpoints, checker configuration and world storage. Keep previous builds for rollback with compatible world backups. The operator must exclude the previous writer before moving a world. Dynamic provisioning retains its own approved templates.

Verify concurrent cold starts, warm reuse without Steam, rejected incomplete builds and isolated world mounts in fixtures. Record two-node Steam entry, startup durations, network bytes, saved changes after Pod replacement, relocation and rollback separately in [#144](https://github.com/astroneer-cluster/astroneeer-cluster/issues/144). Implementation is tracked in [#143](https://github.com/astroneer-cluster/astroneeer-cluster/issues/143).

### Previous-writer exclusion for replicated worlds

[Cluster #42](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42) owns the storage and admission controls. [Router #26](https://github.com/astroneer-cluster/astro-router/issues/26) consumes the recovery decision. The controller coordinates the operation. The storage provider or an independent machine-fencing authority enforces and reports the old writer's exclusion. The authority must keep exclusion in force through replacement attachment and handle the old node's return.

Persist the active writer's Pod UID and node name and UID before losing it. Record the recovery attempt, server and StatefulSet UID, PVC and PV UIDs, CSI driver and volume handle. Unknown writer history holds recovery. The approved authority binds its observation to those identities and the attempt. It reports the current exclusion generation, the time revocation took effect, and a separately timestamped observation of continued exclusion. Configure the authority identity and maximum observation age in the approved deployment. Missing identity, an unavailable authority, missing, expired, future-dated or conflicting evidence, or a change to the attempt or protected resources holds recovery. A Lease, a node condition or taint, RWO/RWOP, and Kubernetes or provider attachment metadata alone cannot establish exclusion.

The hold covers manual starts, controller reconciliation and automatic StatefulSet replacement. The provider interlock must enforce one current durable, monotonically increasing generation per volume at attachment and write enablement. Each authorization admits one target node UID and replacement Pod UID. Verify exclusion before enabling the target. A retry may reuse only that target in the current generation. Retargeting invalidates previous authorizations and requires exclusion of every previous or possibly admitted writer before issuing the next generation. Timeout, restart or authority loss cannot release a fence. Keep prior writers excluded through reattachment and node return. While protection is uncertain, hold new actions and suppress relay traffic for this world. After attachment, confirm the same PVC UID, PV UID and CSI volume handle, a new Pod UID on a different node, and a fresh checker observation from that game instance. Recheck authority, generation, target and current intent after the checker probe and before reporting readiness. Preserve explicit stop and maintenance across controller handover.

The [isolated admission test](design/kubernetes-multinode.md#test-the-hold-without-a-fencing-authority) covers the absent-authority case before Pod creation. The standalone fixture denies Pod creation in `astro-servers` whenever the proposed Pod uses a PVC or a generic ephemeral claim. It must deny automatic StatefulSet replacements and manual requests with the same rule. It must allow claim-free Pods and requests in other namespaces, and leave the StatefulSet and its claim intact. The fixture has no release path and does not grant a right to migrate a running world. Any supported recovery profile must additionally prove provider enforcement for existing Pods, attachment and direct access paths before live fault testing.

At an enabled Playit v2 test site, an operator can replace both relays while the worlds are empty. Follow the [maintenance rollout](guides/provisioning.md#empty-world-playit-relay-rollout). Keeping active sessions during a replacement is open in [router #29](https://github.com/astroneer-cluster/astro-router/issues/29).

#### Isolated world authority

The [storage lab](design/kubernetes-multinode.md#test-the-independent-world-authority) exercises the provider boundary in [#42](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42). It owns synthetic world bytes exclusively, with driver identity `lab.astro.invalid` and test StorageClass `astro-worlds-lab`. It implements no CSI driver and supplies no evidence for Longhorn or real game volumes. Keep it out of deployment profiles and the installer.

Over mutual TLS the pinned controller reads `GET /v1/recovery/{server_id}` and submits `PUT` to the same path with exactly `{attempt,target,expected_generation}`. An attempt has a UUID `id`, `server_id`, `volume` (StatefulSet, PVC and PV UIDs as `statefulset_uid`, `pvc_uid`, `pv_uid`, plus `driver` and `handle`), `previous` and `previous_generation`. Both writer identities use `{node_name,node_uid,pod_uid}`. Bind the replacement Pod to its own dedicated certificate after scheduling and before authorization. Check leadership in Router immediately before requesting a grant. The provider serializes grants with storage operations independently of leadership.

Both successful calls return `{observed_at,evidence,mount}`. Times are whole Unix seconds. Before the first recovery, evidence is null. Otherwise it contains `{authority,attempt,grant,observed_at}` with the same observation time and grant `{generation,target,effective_at}`. A mount is null until attachment succeeds, then `{volume,writer,generation}` describes the active storage binding. Router must withhold readiness on missing attachment or inconsistent, future or expired observations. No supplied observation or grant can authorize a write.

Start at generation 1. Accept a new attempt only against the current attached writer and volume. Require a new Pod UID on a different node from the previous writer. Changing the target within the same attempt requires the last returned generation. Accept an exact retry of the current grant without advancing. Reject replay of old attempts, old generations and used Pod UIDs. Return 409 on conflict and 503 on storage or clock failure. A timed-out client rereads the authority before proceeding. Test concurrent grants, lost responses, provider restart, old connections after revocation, returned writers, forged identities and isolation between volumes. Keep the live CSI and Steam verification separate.

#### Isolated Longhorn and QEMU authority

For [#42](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42), the [host authority](../lab/longhorn-fence/server.py) uses the same authenticated recovery protocol for one planned relocation in a disposable three-VM cluster. The Router profile is `longhorn-qemu`, the StorageClass is `astro-worlds` and the CSI driver is `driver.longhorn.io`. Use two retained worlds. Keep the second on its original writer. Keep the experiment outside all released profiles.

Enroll only while both original games have an exclusive attached volume. Pin the exact live writer, standby Node UID, StatefulSet, PVC, PV, Longhorn handle, controller certificate, webhook trust and host VM identity. Match the original node's system UUID against its QMP peer, executable, PID, boot ID, process start time and open disk inodes. Before failure, install fail-closed validating admission for Pod creation and binding in `astro-servers` and for VolumeAttachment creation. Check its live scope and trust before accepting recovery observations. Protect direct disk, CSI, Longhorn, privileged workload and administrative paths separately. Only trusted controllers and the isolated lab administrator have such access.

The host must verify physical shutdown and durably quarantine both original VM images before reporting exclusion. Never restart either image. Only after that step may the lab administrator mark the node out of service. A taint, a failed QMP request, a missing PID file and attachment records do not establish shutdown. A return test uses a fresh boot disk and fresh replica storage. Neither timeouts nor an authority restart can release the quarantine.

Allow a scheduled replacement Pod for the original StatefulSet after quarantine. Hold every new attachment until the original volume is detached and an authenticated request matches the exact Pending Pod on the approved standby node. Return null mount and evidence before the first grant. Persist the single generation-2 grant before allowing its VolumeAttachment. Authorize only that node and Pod and deny further Pod creation or binding for this world. Accept only exact grant retries. Confirm an exclusive attached CSI and Longhorn volume and the running game's writable mount before serving the new mount. Reject uncertain, conflicting or changed identities and backward time. At any loss of authority hold new operations and routes. Check denial before shutdown, after a process restart, on conflicting attachment and after the old node returns. Verify data and a fresh checker result independently. This host fence depends on exclusive control of the VMs, their startup and the protected namespace. It does not supply general Longhorn fencing.

Run `python3 -B lab/longhorn-fence/test_fence.py -v` on isolated Linux with OpenSSL and QEMU. The test uses a disposable VM without networking or a guest OS and simulated Kubernetes state. Report an absent QEMU binary as a skipped check. Record the three-VM CSI trial, recovery timing, external backup and Steam reconnection separately.

For the private lab, use local endpoint selection on the HTTPS NodePort. Both ingress nodes must host a ready API replica. Query the surviving ingress node during a peer failure and record any timeout before Kubernetes updates its endpoint list. Keep the single movable relay reachable through either node. Measure UDP withdrawal and restoration separately from HTTPS availability.

#### Restore a real game in the disposable Longhorn lab

The [off-cluster Steam exercise](../lab/longhorn-fence/README.md#restore-a-steam-world-without-a-client) for [#42](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42) is independent of the same-claim relocation. Capture only `factory`'s `SaveGames` and `Config` from the authenticated original writer with no players. Require stable saved content, settings, writer and storage identities across two reads. Store an exclusive, private archive and receipt outside Git and the cluster. Reject links, special files, duplicate paths, traversal, unexpected ownership, empty saves and altered evidence.

Stop the original games, controllers, public forwarding and relay. Require detached volumes and removal of the old lab admission gate. Verify the original VM in a planned shutdown trial, or continued quarantine after a failure. Restore into a newly provisioned, retained `astro-worlds` claim with fresh PVC and PV UIDs and CSI handle. Preserve the original claims. Compare every path, type, permission mode, numeric owner and group, modification time in whole seconds, file size and SHA-256 digest before and after remount. Refuse to overwrite an existing archive, volume or workload.

Launching the real server is a separate explicit operation. Keep its original public endpoint and checker, use only the verified new claim and hold the original controllers at zero. Route the test through a private lab NodePort because the recovery authority cannot approve a different volume under the original identity. Check the saved file, stable settings, loaded world and absence of Steam players. Record any external connection and recovery time separately. A client-free preflight does not verify a Steam rejoin.

## Unified operator distribution

The astroneeer-cluster repository owns the TypeScript CLI, npm release workflow, approved K3s templates and the user manual. Publish @mirolab/astroctl only from reviewed main through GitHub Actions. Include version-matched approved templates, excluding site overrides, credentials, backups and world data. A clean packed install must stage locally with no Git, Python, GitHub credentials or network. Preserve --source for reviewed overrides and preserve existing homes. Keep HTTPS and explicit context boundaries unchanged.

## Gameplay diagnostics and resource requests

Checker v0.2.0 adds `fps_history` to status with `window_seconds` 3600, `sample_count`, nullable `min_fps` and `average_fps`, and up to 12 recent samples with RFC 3339 `timestamp`, `fps` and `online_players`. Aggregate occupied samples from existing probes. Keep empty statistics null. Forward an optional nullable RFC 3339 `last_saved_at` from a verified save event. Existing status clients and authorization continue to work.

`--game-cpu` and `--game-memory` set requests for the game on a new site or in `cluster upgrade`. They also work in approved provisioning workloads. Derive a matching template revision for the API and admission. Omitted options preserve the original templates. Keep limits unset. Warn about Pod replacement during upgrade previews. Report server ticks, internal path, external delay and host temperature from read-only observations. Report missing telemetry explicitly. Host preflight warnings are advisory.

A checker with a trusted read-only `CHECKER_GAME_LOG` can report timestamped `Game saved!` events. The default configuration has no such log and reports null. Keep the log private.

Optional relay statistics use `ROUTER_RELAY_STATS_ENABLED=true` on both control and relay. The relay posts bounded per-listener and per-flow counters every ten seconds at `POST /internal/relay/stats` over the existing 8445 mTLS listener with verified relay Pod identity. Static deployments need the corresponding identity, Pod access and network policy before enabling reports. API-only control mTLS on 8443 serves `GET /servers/{id}/relay` with matching delegated actor, server and view or operate permission. Exclude packet contents and client addresses. No manifest enables these statistics, and they are not tested on a real cluster ([router #35](https://github.com/astroneer-cluster/astro-router/issues/35)).
