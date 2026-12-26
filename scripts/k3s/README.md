# K3s scripts

| File | Purpose |
| --- | --- |
| `ubuntu-setup.sh` | Installs K3s, astroctl, Playit and the game servers on Ubuntu or WSL 2. [Manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md) |
| `ubuntu-uninstall.sh` | Backs up the worlds and removes the installation. [Manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md#uninstall) |
| `render-rust-candidate.sh`, `verify-workload-access.sh` | Tools for isolated test clusters, described below |
| `checker-health/`, `provisioning-game/`, `fixtures/` | Images and data for these tests |
| `tests/` | Tests of the scripts. CI runs them. The comment at the top of each file says how to run it. |

For day-to-day use, follow the [manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/operate.md). Use `astroctl cluster explain` for offline guidance, `astroctl cluster status --context "$TEST_CONTEXT"` for read-only Kubernetes inventory and `astroctl auth status` for a separate authenticated HTTPS check. Keep the isolated exercises below away from production. Several of them create resources or interrupt workloads.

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
