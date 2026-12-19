# K3s Deployment Configuration

Keep common resources in `base/` and single-node or multi-node differences in the corresponding `overlays/` directory. The current Kustomize overlays render the `astro-router` and `astro-servers` namespaces.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
```

The common layer will add the game StatefulSets, the checker's internal Services, and the router controller's RBAC and NetworkPolicy. The single-node overlay will use persistent local storage. The multi-node overlay will use attachable CSI volumes and distribute workloads across nodes. See the [integrated SPEC](../../docs/SPEC.md) and [multi-node design](../../docs/kubernetes-multinode.md) for game image, public IP and UDP port, and retention verification criteria.

The planned provisioning deployment installs the `AstroneerServer` CRD, precreates the endpoint reservation ConfigMap, and binds the `astro-api` ServiceAccount to a Role in `astro-servers`. The overlays configure approved images, admission policy, storage, and preallocated ingress IPs mapped to relay listeners. `astro-api` creates the per-server resources at runtime. [Dynamic server provisioning](../../docs/SPEC.md#dynamic-server-provisioning)

## Checker health

Use this wiring when adding game workloads to either overlay. Run the [isolated Docker test](../../scripts/k3s/README.md#verify-checker-health-locally) to exercise the service contract locally.

1. For each registered game in `astro-servers`, expose a ClusterIP Service called `{server}-checker` on TCP `8443` targeting the same Pod port. Select by server ID and registration UID. Configure the sidecar with `CHECKER_SERVER_ID`, `CHECKER_HEALTH_LISTEN=0.0.0.0:8443`, and `CHECKER_POD_UID` from `valueFrom.fieldRef.fieldPath: metadata.uid`. Provide the checker a read-only game settings mount, a writable private socket directory, and a persistent per-server `CHECKER_STATE_DIR` for operations. [Downward API](https://kubernetes.io/docs/concepts/workloads/pods/downward-api/)
2. Use `readinessProbe.tcpSocket.port: 8443` on the checker. Keep world loading out of Pod readiness so the Service has an endpoint while the checker reports `starting`. The router evaluates the game observation separately. [TCP probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/#define-a-tcp-liveness-probe)
3. Allow ingress on TCP `8443` only from router control. Combine `namespaceSelector` for `kubernetes.io/metadata.name: astro-router` and `podSelector` for controller Pods in the same NetworkPolicy `from` entry. Check all policies selecting the game Pod for broader grants. Keep game UDP access in a separate rule for the relay. [NetworkPolicy selectors](https://kubernetes.io/docs/concepts/services-networking/network-policies/#behavior-of-to-and-from-selectors)

Use separate, read-only Secret volumes in each workload's namespace. Issue the checker certificate with the DNS SAN `{server}-checker.astro-servers.svc`. Reserve the client CA for router control health access. Each environment variable below names a mounted PEM file.

| Container | Certificate chain | Private key | Trust bundle |
| --- | --- | --- | --- |
| Checker | `CHECKER_HEALTH_TLS_CERT_FILE` | `CHECKER_HEALTH_TLS_KEY_FILE` | `CHECKER_HEALTH_CLIENT_CA_FILE` |
| Router control | `ROUTER_CHECKER_CLIENT_CERT_FILE` | `ROUTER_CHECKER_CLIENT_KEY_FILE` | `ROUTER_CHECKER_SERVER_CA_FILE` |

On an isolated K3s deployment, run `astro-router check-readiness <server-id> <pod-uid> <game-started-at>` from the controller using the Pod's `metadata.uid` and the game container's `state.running.startedAt`. Verify the initial `not ready` response and then `ready` after the world loads. Repeat across Pod replacement and a game container restart, checking that an older observation cannot complete startup. Confirm that the API and relay Pods cannot connect to the health port. [Integrated health contract](../../docs/SPEC.md#checker-health-over-k3s)
