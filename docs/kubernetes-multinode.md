# Multi-Node Kubernetes Operations Design

Single-node K3s and multi-node Kubernetes use the same server model. Place `astro-api` and the router in the `astro-router` namespace. Give each server one StatefulSet and one PVC in `astro-servers`. The game and Rust checker share a Pod. **Multi-node clusters replicate the API, the controller, and storage volumes. Each server runs at most one game Pod for its world.** [Kubernetes StatefulSet](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/)

## Placement and Failure Recovery

| Component | Multi-node design |
| --- | --- |
| **Kubernetes API** | For K3s high availability with embedded etcd, place three server nodes across separate failure domains. On managed Kubernetes, use the provider's highly available control plane. Size the worker pool independently of the control plane and storage replica counts. [K3s high availability with embedded etcd](https://docs.k3s.io/datastore/ha-embedded) |
| **`astro-api`** | Run at least two Deployment replicas and spread them by `kubernetes.io/hostname`. Use one HTTPS Ingress and Service. Use signed tokens that every replica can verify or a shared session store. Keep per-server authorization and persist provisioning and endpoint reservations in cluster resources so another replica can resume interrupted work. [Kubernetes Pod topology spread constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/) · [Dynamic server provisioning](SPEC.md#dynamic-server-provisioning) |
| **Router controller** | Run the control loop on two nodes and elect a leader through a Kubernetes `Lease`. Only the leader can modify the `scale` subresource of registered StatefulSets. Store desired state, operator stops, and maintenance status in the Kubernetes API. When leadership changes, recheck current resources and in-flight operations. A controller process's local SQLite database cannot serve as a shared work queue. [Kubernetes Leases](https://kubernetes.io/docs/concepts/architecture/leases/), [Kubernetes RBAC](https://kubernetes.io/docs/reference/access-authn-authz/rbac/) |
| **Game UDP relay** | Start with one active relay Pod and reschedule it to another node on failure. Keep each game's ingress IP and `8777/UDP` fixed, and route traffic through the load balancer Service to the corresponding router listener port. Active UDP sessions may drop when the relay or its node is replaced. Before introducing multiple relays, separately verify consistent packet flow distribution and client reconnection after failure. [MetalLB Layer 2 failover](https://metallb.io/concepts/layer2/) |
| **Game and checker** | Use `replicas: 0` or `1` for each server. After a node failure, place the game and checker in the same replacement Pod and attach the existing PVC. Services use stable DNS names. Use distinct ServiceAccounts and NetworkPolicies for `astro-router` and `astro-api` in their shared namespace to allow only the required API and UDP access. |

The router checks Pod and volume state in Kubernetes alongside current checker health. During relocation, drop traffic while the assigned backend is absent. After the volume is safely attached and the replacement Pod appears, the assigned route can carry the launcher's startup UDP checks. Report the server as ready only after a fresh probe from the replacement Pod confirms the UDP binding, RCON response, and loaded world. Verify PlayFab registration and external game joins separately.

## World Storage

- **Single-node clusters** can start with a separate `local-path` PVC for each server. The PVC is tied to the node containing the data, so adding nodes to the cluster does not make the volume available on another node. [K3s local storage](https://docs.k3s.io/add-ons/storage)
- **Multi-node clusters** use CSI storage such as Longhorn that can reattach volumes to another node. For example, place three storage replicas on separate storage nodes. Allow only one game Pod to write to each world. Use `ReadWriteOncePod` if the chosen CSI driver and version support it. With `ReadWriteOnce`, multiple Pods on the same node can use the volume, so verify both that the StatefulSet runs only one instance and that the volume prevents concurrent writers. [Longhorn replicated storage](https://longhorn.io/docs/), [Kubernetes PVC access modes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes)
- **Retention and migration** apply per server. Keep the PVC when scaling down the StatefulSet and use the `Retain` reclaim policy as needed. To migrate a local PVC, stop the game gracefully, back up `Astro/Saved`, and restore it to a PVC in the new StorageClass. Verify the world, settings, and permissions before starting the new Pod. If the old game process may still be running on its previous node, confirm it can no longer write before reattaching the volume. [StatefulSet PVC retention](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#persistentvolumeclaim-retention), [Data risks when force-deleting StatefulSet Pods](https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/)
- Keep world backups outside the cluster in addition to replicating storage. Recovery is possible through the last point at which the game saved. Use the save interval and failure tests to determine tolerable data loss and reconnection time.

## Failover Verification Checklist

| Test | Acceptance criteria |
| --- | --- |
| Game node failure | After writes from the old game instance stop, attach the same PVC on another node. Reconnect to the previous world after a fresh checker probe. Verify that other game instances retain their own worlds. |
| `astro-api` and controller leader node failure | An `astro-api` replica continues handling HTTPS requests. After a leadership change, one start request still creates only one game instance. Servers explicitly stopped by an operator stay stopped. |
| UDP ingress and relay failure | The ingress IP and external `8777/UDP` port stay the same. After the relay recovers, reconnecting reaches the correct server. Use a real Steam client to measure downtime and verify reconnection. |
| Volume and backup restore | Restore worlds and settings from an off-cluster backup to a new PVC and verify that the game registers with PlayFab at its existing public address. |
| Cross-namespace access | Only `astro-api` can call the checker management API with authorization. The router can access only the designated health endpoint and game UDP. The checker cannot be reached directly from outside the cluster. |

The current architecture diagram shows this topology as an extension. Multi-node Kubernetes failover and storage migration must pass this checklist before production use.
