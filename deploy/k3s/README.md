# K3s Deployment Configuration

Keep common resources in `base/` and single-node or multi-node differences in the corresponding `overlays/` directory. The overlays render separate namespaces, identities, and two registered game StatefulSets, `factory` and `second`. Both start at zero replicas. The game image is pinned to the digest from the dedicated server guide. Replace the `astro-checker:local` image reference with the approved checker image for the target cluster.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
```

The single-node overlay uses the K3s `local-path` StorageClass. The multi-node overlay names `astro-worlds`, which an operator must provide through an approved replicated CSI StorageClass before scaling a game. Both retain each server's claim on scale-down or StatefulSet deletion. The claim holds separate directories for the world and checker operations. The game receives only the world directory and the checker mounts it read-only. Keep game and checker state separate when backing up or restoring a world.

Customize the registrations before applying to a shared cluster. Keep each StatefulSet, Service selector, Secret name and the controller's named RBAC resources aligned. The rendered StatefulSets declare zero replicas for initial bootstrap. For a running deployment, preserve the controller's replica intent by applying subsequent workload configuration without setting `spec.replicas`.

The cluster must support `admissionregistration.k8s.io/v1` validating admission policies and enforce NetworkPolicy. The controller's Role allows only registered workload reads and scale writes. The admission policy limits its scale requests to zero or one replica. Game Pods disable Kubernetes API token mounting. [StatefulSet retention](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#persistentvolumeclaim-retention) · [NetworkPolicy](https://kubernetes.io/docs/concepts/services-networking/network-policies/) · [K3s local storage](https://docs.k3s.io/add-ons/storage)

The planned provisioning deployment installs the `AstroneerServer` CRD, precreates the endpoint reservation ConfigMap, and binds the `astro-api` ServiceAccount to a Role in `astro-servers`. The overlays configure approved images, admission policy, storage, and preallocated ingress IPs mapped to relay listeners. `astro-api` creates the per-server resources at runtime. [Dynamic server provisioning](../../docs/SPEC.md#dynamic-server-provisioning)

## Checker health

The example workloads include the checker health wiring below. Run the [isolated Docker test](../../scripts/k3s/README.md#verify-checker-health-locally) to exercise the service contract locally.

1. For each registered game in `astro-servers`, expose a ClusterIP Service called `{server}-checker` on TCP `8443` targeting the same Pod port. The examples select a distinct instance label for each static registration. Configure the sidecar with `CHECKER_SERVER_ID`, `CHECKER_HEALTH_LISTEN=0.0.0.0:8443`, and `CHECKER_POD_UID` from `valueFrom.fieldRef.fieldPath: metadata.uid`. Provide the checker a read-only game settings mount, a writable private socket directory, and a persistent per-server `CHECKER_STATE_DIR` for operations. [Downward API](https://kubernetes.io/docs/concepts/workloads/pods/downward-api/)
2. Use `readinessProbe.tcpSocket.port: 8443` on the checker. Keep world loading out of Pod readiness so the Service has an endpoint while the checker reports `starting`. The router evaluates the game observation separately. [TCP probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/#define-a-tcp-liveness-probe)
3. Allow ingress on TCP `8443` only from router control. Combine `namespaceSelector` for `kubernetes.io/metadata.name: astro-router` and `podSelector` for controller Pods in the same NetworkPolicy `from` entry. Check all policies selecting the game Pod for broader grants. Keep game UDP access in a separate rule for the relay. [NetworkPolicy selectors](https://kubernetes.io/docs/concepts/services-networking/network-policies/#behavior-of-to-and-from-selectors)

Use separate, read-only Secret volumes in each workload's namespace. Issue the checker certificate with the DNS SAN `{server}-checker.astro-servers.svc`. Reserve the client CA for router control health access. Each environment variable below names a mounted PEM file.

Before scaling a server, create its `{server}-checker-health-tls` Secret in `astro-servers` with keys `tls.crt`, `tls.key`, and `client-ca.crt`. Provision the control client's credential separately in `astro-router`. Use a dedicated test CA for the test deployment and keep the private keys and temporary game saves outside Git.

| Container | Certificate chain | Private key | Trust bundle |
| --- | --- | --- | --- |
| Checker | `CHECKER_HEALTH_TLS_CERT_FILE` | `CHECKER_HEALTH_TLS_KEY_FILE` | `CHECKER_HEALTH_CLIENT_CA_FILE` |
| Router control | `ROUTER_CHECKER_CLIENT_CERT_FILE` | `ROUTER_CHECKER_CLIENT_KEY_FILE` | `ROUTER_CHECKER_SERVER_CA_FILE` |

On an isolated K3s deployment, run `astro-router check-readiness <server-id> <pod-uid> <game-started-at>` from the controller using the Pod's `metadata.uid` and the game container's `state.running.startedAt`. Verify the initial `not ready` response and then `ready` after the world loads. Repeat across Pod replacement and a game container restart, checking that an older observation cannot complete startup. Confirm that the API and relay Pods cannot connect to the health port. [Integrated health contract](../../docs/SPEC.md#checker-health-over-k3s)
