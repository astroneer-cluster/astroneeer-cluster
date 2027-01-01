# K3s scripts

| File | Purpose |
| --- | --- |
| `ubuntu-setup.sh` | Installs K3s, astroctl and the game servers on Ubuntu or WSL 2, with or without Playit. [Manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md) |
| `ubuntu-uninstall.sh` | Backs up the worlds and removes the installation. [Manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md#uninstall) |
| `render-rust-candidate.sh`, `verify-workload-access.sh` | Tools for isolated test clusters, described below |
| `shared-builds.sh` | [Install a pinned Steam build and select it for a stopped static server](#shared-steam-builds) |
| `restricted-egress.mjs` | [Restrict outbound traffic for a prepared game in a disposable trial](#restricted-game-egress) |
| `checker-health/`, `provisioning-game/`, `fixtures/` | Images and data for these tests |
| `tests/` | Tests of the scripts. CI runs them. The comment at the top of each file says how to run it. |

For day-to-day use, follow the [manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/operate.md). Use `astroctl cluster explain` for offline guidance, `astroctl cluster status --context "$TEST_CONTEXT"` for read-only Kubernetes inventory and `astroctl auth status` for a separate authenticated HTTPS check. Keep the isolated exercises below away from production. Several of them create resources or interrupt workloads.

## Disposable host tests

Run from the repository root on the host with Git. The tool creates a new Ubuntu 24.04 WSL distribution or OrbStack Linux machine. It uses the guest's own K3s installation and never selects the host's Kubernetes context.

On Windows x64, use PowerShell with WSL 2 enabled and an existing default distribution. The PowerShell wrapper uses installed Node.js 22.14 or later. If Node.js is absent, it verifies a pinned portable Node.js 24 archive and removes the temporary files after the command.

```powershell
.\scripts\k3s\tests\host.ps1 run
```

On Apple Silicon, use native arm64 Node.js 22.14 or later and start OrbStack with the `orb` CLI available. This command also works on Windows with Node.js installed.

```sh
node scripts/k3s/tests/host.mjs run
```

The tool tests the committed `HEAD` using `git archive`. It installs K3s and the management services with two synthetic worlds, verifies the guest and Node.js architectures, checks management access, and repeats installation. It compares the PVC identities, certificates and server inventory. The synthetic Playit agent stays scaled to zero. This test requires Internet access for downloads. It leaves the game stopped and does not prove Steam entry or UDP reachability.

On success `run` uninstalls K3s and deletes the machine. On failure it keeps the machine for inspection. To inspect each step separately, use the following commands. The PowerShell wrapper accepts the same actions, for example `.\scripts\k3s\tests\host.ps1 status`. Run one command at a time. Each test needs a fresh machine.

```sh
node scripts/k3s/tests/host.mjs create
node scripts/k3s/tests/host.mjs status
node scripts/k3s/tests/host.mjs test
node scripts/k3s/tests/host.mjs delete
```

The tool records one machine name in `~/.astroneer-k3s-test` and checks the matching guest marker before deletion. It refuses to reuse another distribution. The test needs TCP ports 80, 443, 6443 and 10250 free. WSL shares these ports and network state with other distributions. Keep the test distribution open while inspecting a running site. The tool never shuts down all of WSL. If a failed first boot leaves an unmarked machine, check the printed name and inspect it before removing it manually.

### Optional game test

For a fresh test site with a dedicated Playit agent and one UDP tunnel, follow the [tunnel setup](../../manual/en/install.md#2-set-up-playit). Set `ASTRO_TEST_PLAYIT_KEY` privately in the host process environment. Run `create` and then `node scripts/k3s/tests/host.mjs test --playit` or `.\scripts\k3s\tests\host.ps1 test -Playit` instead of the synthetic test. The key goes to the guest through stdin. This starts one real world, stops it, starts it again and verifies that a new Pod uses the original PVC. The game stays running for a Steam join. Use a separate external client to verify the advertised address and saved progress. The test machine and its local backups are discarded by `delete`. Never use a production agent or world.

Record the platform and results separately for [#187](https://github.com/astroneer-cluster/astroneeer-cluster/issues/187). A WSL run tests x86_64. An OrbStack run tests ARM64 in a virtualized environment. The direct UDP path still needs a separate check of the original client address and return route.

## Restricted game egress

Use a reviewed checkout on an isolated static direct site with synthetic worlds. This is the [#153 trial](../../docs/SPEC.md#isolated-static-direct-trial). It requires Node 22 or later, OpenSSL, kubectl and the [shared Steam build](#shared-steam-builds) tools. Start with a private IPv4 K3s network, working NetworkPolicy and an unused namespace-local Service name `astro-playfab`. Use only trusted administrators and workloads in `astro-servers`. The trial relies on the Service identity, policy selectors, build cache and admission settings staying under their control.

The dedicated gateway processes PlayFab credentials in memory. Use a separate trial CA and approve that trust boundary before proceeding. The gateway generates a 29-day certificate and stores its key in `astro-playfab-tls`. The game mounts only the public CA. The gateway uses cluster DNS and its own public roots for the upstream connection. Keep debug logging and request capture off. Check the system clock and build a fresh trial before expiration.

Stop and back up the world, pause concurrent changes, select the pinned Rust build using the shared-build procedure and verify that the relay has the matching direct host port. Check all eligible nodes for inet nftables and conntrack support. Permit `NET_ADMIN` only on the first trusted init container in its private network namespace. The runtime containers must drop all capabilities. The init container receives neither a service account token nor world storage.

Run the commands at the repository root. Review each preview before applying. The gateway is shared between restricted worlds. Repeating the setup reuses its certificate. The selection changes only the stopped server template and its restriction label.

```sh
node scripts/k3s/restricted-egress.mjs --context "$CONTEXT" gateway
node scripts/k3s/restricted-egress.mjs --context "$CONTEXT" gateway --apply
node scripts/k3s/restricted-egress.mjs --context "$CONTEXT" select factory
node scripts/k3s/restricted-egress.mjs --context "$CONTEXT" select factory --apply
```

Keep public ingress closed during the trial. Start the selected world in isolation. Inspect `kubectl --context "$CONTEXT" -n astro-servers logs factory-0 -c restrict-egress`. The init container requires a counted drop to the node and the expected DNS answer over UDP and TCP. A missing filter, unsupported kernel or unreachable resolver blocks the game. A failed PlayFab health check must stop the launcher. Check the gateway's `https` logs for 403 (unrecognized request) or 502 (upstream failure). Inspect the checker status, private RCON, registration and heartbeat independently.

Before allowing players, test new connections to controlled endpoints on another world, management, Kubernetes, the host, LAN, metadata, public addresses and external DNS. Check both IP families and compare backend counters with a known reachable control. Exercise DNS rotation, remove the gateway before startup and after registration, then restore it. Verify the retained save after restart. Repeat the selection and tests on the second world and every eligible node. Record external UDP and Steam entry and reconnect separately in [#156](https://github.com/astroneer-cluster/astroneeer-cluster/issues/156).

If any check fails, stop the affected world and retain the claims. Restore a compatible backup and reselect the previous prepared build with `shared-builds.sh`. The filter stays first on build switches. Verify the policy, CA and Pod template again before an isolated restart. The Ubuntu installer refuses to overwrite a restricted selection. Keep general image upgrades, installer reruns and uncontrolled template changes outside this trial. Removing the controls requires the operator's explicit approval. Use the Ubuntu uninstaller for disposal of the entire trial site.

## Shared Steam builds

This opt-in deployment uses the [static storage contract](../../docs/SPEC.md#shared-steam-builds-on-static-multi-node-k3s). Run it from a reviewed checkout or the npm package's `bundle` directory with Bash, jq, sha256sum and kubectl. Use the pinned Rust game image from `cli/updates.json` (0.1.0) and a static server in `astro-servers`. For multiple nodes use Longhorn with NFS clients on every eligible node. Keep your existing per-server claims. World relocation requires movable storage and exclusion of the previous writer.

On each eligible node, provision a dedicated SSD directory at `/var/lib/astroneer/build-cache` owned by UID and GID 1000, mode 0755. Use an empty directory on first setup. Restrict write access to trusted build preparation workloads. The init container uses a directory-type hostPath and fails if the directory is absent. Allow room for each retained version and an in-progress copy. The game itself mounts only the chosen version, read-only.

Create the shared claim once in the selected context. The example requests 20 GiB on the `longhorn` StorageClass. Check the size and class against the site before creating it. Keep it outside the workload lifecycle.

```sh
kubectl --context "$CONTEXT" create -f deploy/k3s/overlays/shared-builds/claim.yaml
kubectl --context "$CONTEXT" -n astro-servers get pvc astro-game-builds
```

On one node, use the [single-node instructions](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/cluster.md) to create a `local-path` ReadWriteOnce claim instead of the Longhorn claim. Use a verified game version and its Windows depot manifest ID. The example is the [recorded build](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/guides/dedicated-server.md#prepare-a-shared-build). Verify availability before use. The helper prints the proposed resources or JSON patch unless you pass `--apply`.

```sh
version=1.47.12.0
manifest=7449191566742934384
bash scripts/k3s/shared-builds.sh --context "$CONTEXT" install "$version" "$manifest"
bash scripts/k3s/shared-builds.sh --context "$CONTEXT" install "$version" "$manifest" --apply
kubectl --context "$CONTEXT" -n astro-servers wait --for=condition=complete --timeout=1h "job/install-build-$manifest"
```

The Job validates and publishes the files under `VERSION-MANIFEST` on the claim. A repeated install reuses the completed matching Job. Keep the Job and its immutable ConfigMap for future selection. If the Job fails, inspect its logs and confirm it has terminated before removing only that failed Job and retrying. If the claim was replaced or the preparation script changed, verify the claim and drain affected workloads before recreating the installer Job. Never overwrite an active build. Quarantine a corrupt directory only after excluding all its users.

Save, stop and back up the selected server. Pause other start and management requests during the switch. The helper checks ownership, replica count, world retention, Pod and claim use, and the current resource version. Review the patch before applying it.

```sh
bash scripts/k3s/shared-builds.sh --context "$CONTEXT" select "$version" "$manifest" factory
bash scripts/k3s/shared-builds.sh --context "$CONTEXT" select "$version" "$manifest" factory --apply
```

Start the server normally. Check the `prepare-build` init log, the game version and the checker status. Repeat for each stopped server. A cold node copies from the shared claim once per build. Each new Pod verifies the full local checksum in `prepare-build` and still needs the shared volume to mount. A game container restart in the same Pod reuses the prepared mount. The game reads its files from the SSD and keeps the existing private Saved mount. Check the selection again after reapplying an installer-generated site. To roll back, stop the server, select the retained previous version and restore a compatible backup if needed.

### Two-node verification

On 2026-12-27, two Ubuntu 24.04 virtual machines ran K3s v1.35.5, Longhorn 1.13.1 with two replicas and the Rust game image 0.1.0. The test used the public IPv4 address of the test environment and distinct UDP ports. Both servers registered with PlayFab. Earlier tests with documentation and private addresses ended with an unexpected game exit, including with a writable copy.

| Measurement | First start | Pod replacement |
| --- | --- | --- |
| Steam transfer for both servers | 2,474,185,808 bytes in one 141-second installation | 0 bytes |
| Game build data read from NFS per node | 2,625,498,785 bytes | 0 bytes |
| SSD preparation and checksum verification | 42 and 43 seconds | 8 and 9 seconds |
| Pod creation to observed checker readiness with a named world | 178 and 186 seconds | About 100 seconds each |

The readiness times include volume attachment and game startup. They exclude the separate installation Job. These measurements describe this test environment. The checker and RCON confirmed separate server-created saves after Pod replacement. The idle servers reported about 3 FPS with no players.

One stopped server moved to the second node and selected a marked test copy of the same game version. Its original save loaded. After restoring the backup, the save bytes matched and the server reopened that world with the original build. The other Pod kept running without a restart. Steam returned HTTP 401 for the earlier manifest, so the test covers switching build paths and restoring a backup within one version. [Verification record and remaining checks](https://github.com/astroneer-cluster/astroneeer-cluster/issues/144) includes the pending Steam join and cross-version rollback.

## Initialize the installation home

Install the current `@mirolab/astroctl` on Node.js 22.14 or later. The CLI stages bundled manifests offline. Use the optional --source flag for a reviewed cluster checkout. Run lab commands only against disposable sites. Keep credential files private (mode 0600 on POSIX).

```sh
astroctl cluster install
astroctl cluster install --home "/srv/Astroneer Cluster"
```

`--home` takes precedence over `ASTRONEER_HOME`. Relative paths are resolved from the working directory, and `~/` expands to your home directory. The installer stages the deployment manifests, guides and operations scripts in a private `cluster` subdirectory inside the selected home. A second run preserves the staged configuration so operators can edit it safely. An existing unrelated `cluster` directory is reported rather than overwritten.

Use the staged `cluster/deploy/k3s/README.md` to configure and apply the manifests to your chosen K3s context. The installer prepares local deployment files and each game continues storing its world on a dedicated Kubernetes PVC. Keep the operator's credential files and backups outside Git.

The default `--ingress direct` keeps the existing deployment choices. To stage a single manually allocated UDP tunnel in a **fresh** home, follow the [static Playit site](../../docs/guides/static-playit-site.md) guide. Only the selected site overlay sets the factory address, reserved origin and game Pod port.

## Render the Rust game candidate

Use a disposable checkout or staged installation for [cluster #49](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49). The renderer needs Bash, `jq` and `kubectl`. It runs `kubectl kustomize` followed by an empty `kubectl patch --local` to read the manifests as JSON without cluster access. On success it writes one Kubernetes `v1/List` to stdout. It accepts only the static pair `factory` and `second` with zero replicas. It runs `configure` with `--initialize-rcon` and removes the stop hook of the earlier image with its ConfigMap. Run `bash scripts/k3s/tests/test-rust-candidate.sh` to compare both candidates with their original profiles.

Set `GAME_DIGEST` to the verified `sha256:…` digest of `ghcr.io/astroneer-cluster/astroneer-game-server`. The [static registry](../../deploy/k3s/base/management/registry.json) uses documentation addresses for `factory` and `second`. For an isolated trial supply the two approved, distinct IPv4 endpoints there, both on UDP 8777.

```sh
bash scripts/k3s/render-rust-candidate.sh single-node --digest "$GAME_DIGEST"
bash scripts/k3s/render-rust-candidate.sh multi-node --digest "$GAME_DIGEST"
```

Review the image digest on both `configure-game` and `game`, the init arguments, and the absence of the upstream stop hook. Keep the image's default `serve` command so PID 1 receives SIGTERM directly. Both StatefulSets start at zero. The output reuses the static resource names and PVC identities. **Never apply it to a live installation.**

For a separate runtime trial, prepare the [checker image, health certificates and storage](../../deploy/k3s/README.md#checker-health) in a fresh cluster. Record readiness, Steam entry, a saved change, exit code 0 within 120 seconds and recovery on the same PVC after restart and Pod replacement. Check the peer's world throughout. Rehearse rollback with the original static overlay and a verified pre-trial backup on isolated storage. Leave existing Direct and Playit registrations on their approved revisions.

## Verify checker health locally

Run from the cluster repository with Docker and the sibling `astro-checker` and `astro-router` checkouts. The test image copies the two release binaries into a Node.js 24 container with OpenSSL. The runtime uses a private loopback network, maps the checker Service name to that network, and creates temporary certificates, settings, and SQLite data in memory.

```sh
docker build -t astro-checker:health-test ../astro-checker
docker build -t astro-router:health-test ../astro-router
docker build -t astro-health-check:local \
  --build-arg CHECKER_IMAGE=astro-checker:health-test \
  --build-arg ROUTER_IMAGE=astro-router:health-test scripts/k3s/checker-health
docker run --rm --network none --read-only --tmpfs /tmp \
  --add-host factory-checker.astro-servers.svc:127.0.0.1 astro-health-check:local
```

The test expects the router to report `not ready` while the game loads, then `ready` after a mock UDP binding and RCON response identify the world. It checks that a different Pod UID or a later game start invalidates the observation. The checker must reject clients with missing or unrelated certificates and expose only the status route. The router must reject a server signed by an untrusted CA. The test also submits a slow action through the Unix socket and checks that status updates continue.

The test exits zero on success. Cluster DNS, Secret mounts, NetworkPolicy and actual game startup require [deployment verification](../../deploy/k3s/README.md#checker-health).

## Verify registered workload access

After applying the single-node overlay to an isolated K3s cluster, run with a context authorized to impersonate the four ServiceAccounts.

```sh
sh scripts/k3s/verify-workload-access.sh <kube-context>
```

The script checks scoped workload reads, denies unrelated writes and PVC deletion, and uses server-side dry runs to verify that the router may scale a registered workload to zero or one replica. It does not change a StatefulSet. Verify source-dependent NetworkPolicy rules and Pod readiness separately with the [checker health deployment instructions](../../deploy/k3s/README.md#checker-health).

## Verify HTTPS management

Run the read-only CLI check against the [HTTPS management deployment](../../deploy/k3s/README.md#https-management) on an isolated cluster. Supply the operator and viewer credential files used to provision the API Secret. With both test servers running, expect distinct authorized responses for `factory` and `second`, a rejected unauthenticated request, a denied viewer request for `second`, and a missing registration.

```sh
astroctl lab verify-management --host astro.example.test \
  --ca /secure/ingress-ca.crt --operator /secure/operator --viewer /secure/viewer
```

For local testing, forward the Traefik Service HTTPS port to loopback using `kubectl --context <test-context> -n kube-system port-forward service/traefik 12743:443`. Add `--address 127.0.0.1 --port 12743` to the script command. The script verifies the certificate against the Ingress hostname.

With the `second` checker offline, rerun with `--second-unavailable`. The operator receives `503` from the second status path while `factory` remains available. The script reads status only. Confirm local world readiness separately with the checker and router.

## Verify lifecycle on a test cluster

Use the [single-controller overlay](../../deploy/k3s/README.md#single-controller-lifecycle) with dedicated test worlds. The exercise **starts and stops `factory` and restarts the router control Deployment**. Start with `factory` stopped, `second` ready and both registrations on demand. The test operator needs `kubectl` access to read the workloads and PVCs, port-forward the Traefik Service and restart the control Deployment. The test connects to the chosen context over an ephemeral loopback port.

```sh
astroctl lab verify-lifecycle --context "$TEST_CONTEXT" --host astro.example.test \
  --ca /secure/ingress-ca.crt --operator /secure/operator --viewer /secure/viewer
```

The script checks viewer denial and concurrent submission from an offline checker, waits for the operation and fresh game readiness, submits a stop and verifies the same operation after a controller restart. It checks that the first PVC retains its identity and the second server stays available. On interruption, inspect the server's operation before retrying and return `factory` to the stopped state.

For live acceptance, save a known change on each test world and record the corresponding operation IDs and active save names. Check that repeating the same request returns its operation and using that key for a different action returns `409`. After stopping and restarting one game and replacing its Pod, verify its previous progress and settings, and check the second world independently. Record the actual game image, save progress and external joins separately from the simulated UDP and RCON results.

## Verify the provisioning registry

Install the [registration schema](../../deploy/k3s/README.md#provisioning-registry-schema) on a disposable cluster without provisioning controllers. This test **creates one registration and writes pending status** in `astro-servers`. It leaves the registration in place for inspection until the test cluster is discarded. Never enable provisioning on the test cluster with these fixtures present.

```sh
astroctl lab verify-registration --context "$TEST_CONTEXT"
```

The script uses a unique name and operation ID for each run. The [sample request](fixtures/registration.json) uses synthetic values. The script verifies invalid identities and digests, immutable acceptance, status defaults and subresource isolation. Server-side dry runs exercise route prerequisites, completed startup, terminal failure and invalid endpoint details.

## Cluster operations and recovery

Review the [deployment prerequisites](../../deploy/k3s/README.md) and choose one site overlay. Use `astroctl cluster verify --context "$TEST_CONTEXT"` for read-only inspection. Check [live game progress](../../docs/verification/live-worlds.md) and [external connections](../../deploy/k3s/base/relay/README.md#acceptance) separately.

Before recovery, stop the selected game, verify server and claim identity, exclude any previous writer and preserve a current backup outside the cluster. Keep the checker database separate from game data. Test the restore in isolation and follow the [world storage procedure](../../docs/design/kubernetes-multinode.md#world-storage).
