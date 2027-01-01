# Multi-node Kubernetes design

**This page describes the target.** The multi-node overlays still run one API Pod and one controller. The Ubuntu installer can add a second WSL node for Playit and the relay, but every world stays on node 1. Moving a world to another node after a failure is open in [#42](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42).

Single-node K3s and multi-node Kubernetes use the same server model. Place `astro-api` and the router in the `astro-router` namespace. Give each server one StatefulSet and one PVC in `astro-servers`. The game and Rust checker share a Pod. **Multi-node clusters replicate the API, the controller, and storage volumes. Each server runs at most one game Pod for its world.** [Kubernetes StatefulSet](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/)

## Placement and Failure Recovery

| Component | Multi-node design |
| --- | --- |
| **Kubernetes API** | For K3s high availability with embedded etcd, place three server nodes across separate failure domains. On managed Kubernetes, use the provider's highly available control plane. Size the worker pool independently of the control plane and storage replica counts. [K3s high availability with embedded etcd](https://docs.k3s.io/datastore/ha-embedded) |
| **`astro-api`** | Run at least two Deployment replicas and spread them by `kubernetes.io/hostname`. Use one HTTPS Ingress and Service. Every replica reads the same bearer tokens from the `astro-api-tokens` Secret. Keep per-server authorization and persist provisioning and endpoint reservations in cluster resources so another replica can resume interrupted work. [Kubernetes Pod topology spread constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/) · [Dynamic server provisioning](../SPEC.md#dynamic-server-provisioning) |
| **Router controller** | Run the control loop on two nodes and elect a leader through a Kubernetes `Lease`. Only the leader can modify the `scale` subresource of registered StatefulSets. Store desired state, operator stops, and maintenance status in the Kubernetes API. When leadership changes, recheck current resources and in-flight operations. A controller process's local SQLite database cannot serve as a shared work queue. [Kubernetes Leases](https://kubernetes.io/docs/concepts/architecture/leases/), [Kubernetes RBAC](https://kubernetes.io/docs/reference/access-authn-authz/rbac/) |
| **Game UDP relay** | Two relays on two nodes work, and two players joined through different relays at the same time. Replacing a relay still interrupts its sessions ([router #29](https://github.com/astroneer-cluster/astro-router/issues/29)). Keep each game's ingress IP and `8777/UDP` fixed, and route traffic through the load balancer Service to the corresponding router listener port. [MetalLB Layer 2 failover](https://metallb.io/concepts/layer2/) |
| **Game and checker** | Use `replicas: 0` or `1` for each server. After a node failure, place the game and checker in the same replacement Pod and attach the existing PVC. Services use stable DNS names. Use distinct ServiceAccounts and NetworkPolicies for `astro-router` and `astro-api` in their shared namespace to allow only the required API and UDP access. |

The router checks Pod and volume state in Kubernetes alongside current checker health. During relocation, drop traffic while the assigned backend is absent. After the volume is safely attached and the replacement Pod appears, the assigned route can carry the launcher's startup UDP checks. Report the server as ready only after a fresh probe from the replacement Pod confirms the UDP binding, RCON response, and loaded world. Verify PlayFab registration and external game joins separately.

## World Storage

- **Single-node clusters** can start with a separate `local-path` PVC for each server. The PVC is tied to the node containing the data, so adding nodes to the cluster does not make the volume available on another node. [K3s local storage](https://docs.k3s.io/add-ons/storage)
- **Multi-node clusters** use CSI storage such as Longhorn that can reattach volumes to another node. For example, place three storage replicas on separate storage nodes. Allow only one game Pod to write to each world. Use `ReadWriteOncePod` if the chosen CSI driver and version support it. With `ReadWriteOnce`, multiple Pods on the same node can use the volume, so verify both that the StatefulSet runs only one instance and that the volume prevents concurrent writers. [Longhorn replicated storage](https://longhorn.io/docs/), [Kubernetes PVC access modes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes)
- **Retention and migration** apply per server. Keep the PVC when scaling down the StatefulSet and use the `Retain` reclaim policy as needed. To migrate a local PVC, stop the game gracefully, back up `Astro/Saved`, and restore it to a PVC in the new StorageClass. Verify the world, settings, and permissions before starting the new Pod. If the old game process may still be running on its previous node, confirm it can no longer write before reattaching the volume. [StatefulSet PVC retention](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#persistentvolumeclaim-retention), [Data risks when force-deleting StatefulSet Pods](https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/)
- Keep world backups outside the cluster in addition to replicating storage. Recovery is possible through the last point at which the game saved. Use the save interval and failure tests to determine tolerable data loss and reconnection time.

## Isolated recovery exercise

Use this procedure to collect evidence for [cluster #42](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42) and [router #26](https://github.com/astroneer-cluster/astro-router/issues/26). The [single-node exercise](https://github.com/astroneer-cluster/astro-router/issues/6#issuecomment-7867031286) recovered one start operation after a 34.4-second handover with simulated games. Its election mode requires a pinned node and `local-path`. The [two-VM exercise](https://github.com/astroneer-cluster/astroneeer-cluster/issues/6#issuecomment-7884533864) verified graceful Longhorn claim reattachment. The [multi-node examples](../../deploy/k3s/README.md#https-management) still need the replicated API, a controller supporting safe relocation and an operator-provided `astro-worlds` StorageClass.

### Test the hold without a fencing authority

Use a fresh, disposable k3d cluster with a context named `k3d-astroneer-exclusion-*`, Kubernetes 1.35, and the K3s `local-path` provisioner. Provide the test context explicitly through a kubeconfig for the disposable cluster. The verifier requires that `astro-servers` does not yet exist.

```sh
astroctl lab verify-world-reattachment-hold --context k3d-astroneer-exclusion-lab
```

The [standalone admission fixture](../../deploy/k3s/fixtures/world-reattachment-hold.yaml) holds new claim-backed Pods in `astro-servers` even when a StatefulSet still requests one replica. The verifier first creates a synthetic local writer, then applies the hold and deletes that Pod gracefully. Compare the StatefulSet controller's denied replacement, the remaining replica intent and the original claim UID. The verifier also checks that manual claim-backed Pods are denied and unrelated Pod requests are allowed. Keep the fixture confined to the disposable cluster and remove the cluster once the results are recorded.

This test records Pod admission behavior. Independent enforcement of write exclusion and positive authorization at CSI attachment remain prerequisites for injecting a game-node fault.

### Test the independent world authority

The [isolated authority](../../lab/world-authority/authority.py) stores synthetic world bytes on an independent Linux host. It exercises the [grant and mount contract](../SPEC.md#isolated-world-authority) with real SQLite transactions and mutual TLS. The driver name `lab.astro.invalid`, class `astro-worlds-lab` and Pod, PVC and PV identities belong to the fixture. Here a mount means an authenticated read-write binding to the service's object. There is no CSI plugin, filesystem mount, storage replication or game process. These results cannot authorize Longhorn recovery.

From the repository root on Linux, run the first check with Python 3.11+ and OpenSSL 3. It creates temporary credentials and two volumes. It checks concurrent grants, a write already in progress, denial on an open TLS connection after revocation, replay, clock rollback, lost storage, restart and isolation of the second world. No cluster or existing credentials are required.

```sh
python3 -B lab/world-authority/test_authority.py -v
```

For the optional Router check, build an [astro-router](https://github.com/astroneer-cluster/astro-router) binary supporting the isolated profile. Provide its absolute path. The [harness](../../lab/world-authority/test-router.sh) uses `ip`, `sudo -n`, `unshare` and `runuser` on a disposable Linux host to create private mount and network namespaces with only loopback, synthetic service account files and a private hosts file. The unprivileged test runs Router control and relay against the authority, a simulated Kubernetes API and a simulated checker.

```sh
bash lab/world-authority/test-router.sh /absolute/path/to/astro-router
```

#### Run the provider separately

1. Use an isolated trusted storage account with a private directory (mode `0700`) on a local durable filesystem. Keep the SQLite database, journal, certificates, keys and input JSON outside Git. Deny every writer filesystem access to the authority and its backups. Run one authority for the database. Do not copy, roll back, replace or reinitialize it after a failure. This fixture assumes a trusted host, clock, enrollment process and private network. It provides no protection against a malicious administrator, database rollback or copied client keys.
2. Issue a dedicated server certificate for the authority hostname, a controller client certificate and one new client key and certificate per scheduled writer. Use a test CA with certificate signing key usage. Only the operator holds the CA key. For each client, compute the lowercase leaf fingerprint with `openssl x509 -in client.crt -outform DER | sha256sum` and use only the hex value. The controller can read and request grants. Its key must never reach a writer.
3. Set `$LAB` to the private directory. In `initial.json` use `{"authority":"lab","controller_sha256":"…","worlds":[{"server_id":"alpha","volume":{…},"writer":{…},"sha256":"…"}]}`. Supply each distinct volume and initial writer from the [contract](../SPEC.md#isolated-world-authority), including the exact UIDs and handle. Use the writer fingerprint in `sha256`. Initialize a fresh database once, then start the [server](../../lab/world-authority/server.py) on loopback. Restart with the same database and identity.

```sh
python3 -B lab/world-authority/server.py init "$LAB/worlds.sqlite3" "$LAB/initial.json"
python3 -B lab/world-authority/server.py serve "$LAB/worlds.sqlite3" \
  --cert "$LAB/server.crt" --key "$LAB/server.key" --ca "$LAB/clients-ca.crt"
```

4. The initial writer attaches with an empty `POST /v1/world/alpha/1` to the HTTPS listener on port 9443. A successful attachment returns 204. At the same path `PUT` replaces the object with up to 1 MiB of bytes and returns 204. `GET` reads it back. Every operation checks the current generation and the writer's certificate inside the transaction, including on existing connections. A durable attachment survives service restarts. A missing database, failed transaction or backward clock holds operations.
5. Only after the replacement is scheduled, independently verify its assigned Pod UID, owner, node name and UID, and volume identity against the fixture. Have that isolated client generate a fresh private key and provide a certificate signing request. Verify the requester through the trusted lab supervisor before signing. Deliver the certificate only to that client. Never reuse a shared workload Secret or let clients self-enroll. Register that leaf fingerprint locally in `target.json` with `{"server_id":"alpha","writer":{…},"sha256":"…"}`. Enrollment can run while the provider is online. It gives no attachment or write permission.

```sh
python3 -B lab/world-authority/server.py enroll "$LAB/worlds.sqlite3" "$LAB/target.json"
```

6. Router records the original writer before loss and checks the live Lease and intent before submitting the replacement. The provider has no Kubernetes credentials. It serializes the generation check, revocation of every earlier binding and the new grant with all data operations. A request from a former leader already in flight may win the generation check. A successor must reread the durable grant after takeover or timeout and reconcile intent before proceeding. The new client can attach only after a grant for its exact identity, using the granted generation in the URL. Keep the old client running and verify further writes fail while the replacement reads the final committed bytes. Recheck the second world separately.

### Prepare the test environment

1. Select an isolated context, two disposable worlds and a separate off-cluster backup destination. Record cluster version, image digests, game, launcher and Steam builds, placement across failure domains, approved test addresses and recovery time and data-loss targets. Ensure the control plane and storage can maintain quorum during each planned node loss.
2. With the storage operator and router maintainer, select the replicated CSI driver, version, StorageClass and access mode. Document how the provider blocks a previous writer, which trusted source confirms it, how that record identifies the volume and old node, its freshness rules, required read permissions and how reattachment is prevented while evidence is missing. Verify this interlock also covers autonomous Kubernetes rescheduling. Defer the node fault until these checks are supported.
3. Render both storage overlays and server-side dry-run the selected test configuration. Verify the placement and identities above, shared API authentication, one ready Lease holder, two relays on separate nodes, stable ingress and two independently retained claims. Reproduce [two-world lifecycle](https://github.com/astroneer-cluster/astroneeer-cluster/issues/4) and [public UDP and Steam](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5) checks before injecting live faults.
4. Give each world a distinct saved change and setting. Record the active save, its last confirmed progress and UTC save time. Capture each server ID, route, Pod UID, game start time, node, PVC and PV names and UIDs, and CSI volume handle. Confirm a recoverable external backup before testing.

### Inject one fault per run

Use a common UTC clock and retain the initial failures as well as successful retries. Return the cluster to a healthy baseline and verify both worlds before the next run. Record simulated and live trials separately.

| Run | Action and required observations |
| --- | --- |
| API and control | Submit an authenticated start for a stopped world. During startup, fail the node hosting an API replica and the Lease holder, or test each node separately if placed apart. Continuously query HTTPS through ingress. Record responses, Lease UID, holder and term, ready endpoints and scale writes. Retry the same key as the same actor. Require the original operation ID and Location, one writer and at most one game instance. Repeat with the other world explicitly stopped and then in maintenance. Verify each intent survives handover. |
| Game and storage | Isolate the active game node while retaining independent access to storage evidence. First withhold confirmation of fencing and check that recovery waits. While its backend is absent, datagrams to this game must receive no response from either world. Then use the agreed provider procedure. Capture rejection of old-node writes or equivalent authoritative revocation evidence **before** new-node attachment. Require the same PVC UID, PV UID and volume handle, a different node and new Pod UID. Verify the original world and settings, continued health of the second world, and continued exclusion of the former writer when its node returns. |
| Relay and ingress | Fail one relay node. Verify that the remaining relay serves both original addresses and that a replacement joins later. Test both addresses after convergence and verify the reply source and destination world. |

If fencing evidence is stale, conflicting or absent, keep recovery pending and escalate to the storage operator. A new Lease term, an unreachable node, or removal of a Pod or attachment object cannot establish writer exclusion. Avoid forced deletion and forced attachment. If a replacement can write before exclusion is confirmed, halt the trial, isolate access to the test volume and preserve provider events for investigation.

For each replacement game, record endpoint appearance, launcher probe and [current-instance readiness](../SPEC.md#checker-health-over-k3s). After both game and relay faults, check both PlayFab registrations and recheck the access boundaries below. Record the first successful Steam rejoin at the original `IP:8777/UDP`, time from fault to rejoin, the last recovered saved change and its age at the fault. Keep an unobserved event open in the results.

### Recover from an external backup

1. Complete an explicit save and a graceful stop. Verify the operation and game shutdown. `astroctl backup` writes the PVC's `world` directory, mounted as `Astro/Saved`, to one archive without the checker state. Record the backup timestamp, server ID, integrity digest and protected external location outside Git.
2. Use a fresh isolated target with the game at zero replicas and a new retained claim. For local storage migration, prepare the target StatefulSet with the approved CSI claim template from the start. Keep the original claim intact and the old workload stopped. Check the backup identity and digest, restore it with `astroctl restore --file FILE --from OLD_ID` and verify the owner, permissions and active save before startup. The command restores the saved games only, so copy the settings yourself.
3. Ensure only the recovery environment can advertise the test endpoint. Start through the authenticated API. Check fresh readiness, PlayFab registration, Steam rejoin, the saved change and the other world's isolation. Record the new claim UID and the restored save point separately from the same-claim failover result. On failure keep the target stopped, preserve both claims and verify exclusive endpoint ownership before returning to the source.

Attach the sanitized timeline, versions, provider evidence and observed recovery times and save points to both issues. Keep credentials, archives and world files outside Git. Compare results to the agreed targets before approving the tested profile.

## Failover verification checklist

| Test | Acceptance criteria |
| --- | --- |
| Game node failure | After writes from the old game instance stop, attach the same PVC on another node. Reconnect to the previous world after a fresh checker probe. Verify that other game instances retain their own worlds. |
| `astro-api` and controller leader node failure | An `astro-api` replica continues handling HTTPS requests. After a leadership change, one start request still creates only one game instance. Servers explicitly stopped by an operator stay stopped. |
| UDP ingress and relay failure | The ingress IP and external `8777/UDP` port stay the same. After the relay recovers, reconnecting reaches the correct server. Use a real Steam client to measure downtime and verify reconnection. |
| Volume and backup restore | Restore worlds and settings from an off-cluster backup to a new PVC and verify that the game registers with PlayFab at its existing public address. |
| Cross-namespace access | Only `astro-api` can call the checker management API with authorization. The router can access only the designated health endpoint and game UDP. The checker cannot be reached directly from outside the cluster. |

Multi-node Kubernetes failover and storage migration must pass this checklist before production use.
