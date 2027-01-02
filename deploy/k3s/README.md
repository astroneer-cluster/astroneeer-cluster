# K3s deployment templates

For a normal installation, use the [Ubuntu installer](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md). It fills in these templates for you. Use them directly for tests, for your own K3s cluster or for a site with a different structure.

The [astroctl manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/astroctl.md) explains how to inspect an existing cluster. `astroctl cluster explain` works offline. `astroctl cluster namespaces --context "$TEST_CONTEXT"` and `astroctl cluster ports --context "$TEST_CONTEXT"` query the selected cluster with Kubernetes credentials. The base overlays below supply no management gateway.

Keep common resources in `base/` and single-node or multi-node differences in the corresponding `overlays/` directory. The overlays render separate namespaces, identities, and two registered game StatefulSets, `factory` and `second`. Both start at zero replicas. The templates pin the earlier game image `ghcr.io/birdhimself/astroneer-server`. After the deployment, [`astroctl cluster upgrade`](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/operate.md#change-the-game-image) replaces it with ours on each stopped server. Replace the service images `astro-api:local`, `astro-router:local` and `astro-checker:local` with the released images by digest. The [API](https://github.com/astroneer-cluster/astro-api/releases), [router](https://github.com/astroneer-cluster/astro-router/releases) and [checker](https://github.com/astroneer-cluster/astro-checker/releases) release notes list the digests.

`astroctl cluster install --ingress playit --public-ip IP --public-port PORT --origin-ip IP` writes a `site` overlay for one Playit tunnel. The [static Playit site](../../docs/guides/static-playit-site.md) guide explains it.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
```

The single-node overlay uses the K3s `local-path` StorageClass. The multi-node overlay names `astro-worlds`, which an operator must provide through an approved replicated CSI StorageClass before scaling a game. Both retain each server's claim on scale-down or StatefulSet deletion. The claim holds separate directories for the world and checker operations. The game receives only the world directory and the checker mounts it read-only. Keep game and checker state separate when backing up or restoring a world.

Customize the registrations before applying to a shared cluster. Keep each StatefulSet, Service selector, Secret name and the controller's named RBAC resources aligned. The rendered StatefulSets declare zero replicas for initial bootstrap. For a running deployment, preserve the controller's replica intent by applying subsequent workload configuration without setting `spec.replicas`.

The cluster must support `admissionregistration.k8s.io/v1` validating admission policies and enforce NetworkPolicy. The controller's Role allows only registered workload reads and scale writes. The admission policy limits its scale requests to zero or one replica. Game Pods disable Kubernetes API token mounting. [StatefulSet retention](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#persistentvolumeclaim-retention) · [NetworkPolicy](https://kubernetes.io/docs/concepts/services-networking/network-policies/) · [K3s local storage](https://docs.k3s.io/add-ons/storage)

The [opt-in single-node Playit provisioning profile](../../docs/guides/provisioning.md#prepare-an-isolated-profile) adds the Role for the `astro-api` ServiceAccount, the admission webhook and the approved template. Install the CRD from `deploy/k3s/registry` and the endpoint reservations with `astroctl cluster reservations` first. The overlays configure approved images, admission policy, storage, and preallocated ingress IPs mapped to relay listeners. `astro-api` creates the per-server resources at runtime. [Dynamic server provisioning](../../docs/SPEC.md#dynamic-server-provisioning)

Use the [static UDP relay overlays](base/relay/README.md) for private two-world forwarding checks and site-specific load balancer configuration.

## Graceful game termination

Static workloads and revision 4 registrations use the hook below. [Revision 5 registrations](../../docs/SPEC.md#rust-game-provisioning-revisions) use native Rust configuration and SIGTERM.

The [game hook](base/stop-game.ts) runs with a digest-pinned Deno binary staged by an unprivileged init container and uses a Linux process file descriptor to send SIGINT only to the foreground launcher child of PID 1. Verify that the target kernel and runtime support `pidfd_open`, `pidfd_send_signal` and `/proc/1/task/1/children`. Our game image runs its launcher as PID 1 and handles SIGTERM itself, so the hook finds no Python launcher there and sends nothing. The immutable hook needs Deno’s --allow-all to inspect /proc and call libc. Its offline invocation uses only the local script and adds no Linux capabilities, host namespace or service account token. Require glibc 2.36 or later in the selected game and fixture images. Keep container PID namespaces separate. Recheck the direct child command and PID 1 signal handling whenever changing the image. With no matching child, including the mock game, the hook returns without sending any signal.

The hook returns immediately after signaling. The pinned Bash process continues waiting for the launcher when kubelet requests termination. Waiting inside the hook can leave its process running when the PID namespace exits. [Kubernetes hook ordering](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/) · [Linux PID namespaces](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html)

For a static update, stage the immutable ConfigMap first. Do not apply the complete overlay to a live pair. It includes both StatefulSets at zero replicas and changes both Pod templates. Quiesce one world, save it independently and verify that save before stopping it. The original Pod lacks the new hook. Update only that stopped world's Pod template, restore its desired state and verify the save and peer before repeating for the other world. Retain the previous ConfigMap until no Pod template or rollback depends on it. Follow the [provisioning revision procedure](../../docs/guides/provisioning.md#game-hook-revisions) for dynamic sites.

Sites staged by astroctl 0.2.0 or earlier copy the hook runtime without `cp -f`. After a node restart their game Pods stay in `Error` and the `stage-stop` log shows `cannot create regular file '/hook/deno': Permission denied`. Update the init command and replace the failed Pod. Its world claim is retained. The template change also replaces a running game Pod, so save and stop that world first.

```sh
kubectl --context "$CONTEXT" -n astro-servers patch statefulset factory --type=json -p '[
  {"op":"test","path":"/spec/template/spec/initContainers/1/name","value":"stage-stop"},
  {"op":"replace","path":"/spec/template/spec/initContainers/1/command/2",
   "value":"cp -f \"$(command -v deno)\" /hook/deno && chmod 0555 /hook/deno"}]'
kubectl --context "$CONTEXT" -n astro-servers delete pod factory-0
```

During a test stop, watch the game logs, Pod container termination status and events before the Pod disappears. Record the launcher's graceful shutdown message, game exit code 0, elapsed time below 120 seconds and any `FailedPreStopHook` event. A successful stop operation alone cannot prove graceful process exit. Restart on the original claim, verify the saved change and settings, then repeat after a separate Pod replacement while checking the second world's availability and data. [Acceptance criteria](../../docs/SPEC.md#graceful-k3s-game-termination)

## HTTPS management

Select either `single-node-management` or `multi-node-management` to add the [management transport](../../docs/SPEC.md#management-transport) to its corresponding storage overlay. Both run one API Pod and one control Pod. Multi-node leader election and storage failover require separate verification. To switch storage classes, follow the [world storage migration procedure](../../docs/design/kubernetes-multinode.md#world-storage). The existing StatefulSet claim template is immutable.

```sh
kubectl kustomize deploy/k3s/overlays/single-node-management
kubectl kustomize deploy/k3s/overlays/multi-node-management
```

Set the Ingress hostname in both the rule and TLS hosts list. The example uses the K3s Traefik controller in `kube-system`, the `websecure` entry point and `astro.example.test`. Verify the controller label matches the network policy. Only its Pods may reach the private API over TCP `8080`. The public ingress sends `/api` requests to this API. The control Service at `astro-router-control.astro-router.svc:8443` accepts API traffic only. [Traefik Ingress annotations](https://doc.traefik.io/traefik/reference/routing-configuration/kubernetes/ingress/)

The [API configuration](base/management/config.json) grants `operator` access to both servers and `viewer` access to `factory` only. The [router registry](base/management/registry.json) uses documentation addresses and on-demand policy. Keep server IDs aligned in both files and supply the site's reserved endpoints before enabling game traffic. Both services read their configuration at startup. Changing a generated ConfigMap rolls its Deployment. Roll the affected workloads after rotating credentials.

Create the two [checker health Secrets](#checker-health) and the following additional Secrets before starting workloads. Each checker serves both ports with its own Service DNS certificate. Use separate issuing CAs for the three internal **client** roles. Store only public CA certificates in the trust bundles.

| Namespace | Secret | Keys and purpose |
| --- | --- | --- |
| `astro-servers` | `checker-management-client-ca` | `client-ca.crt` verifies API clients on checker TCP `8444`. |
| `astro-router` | `astro-api-checker-client` | `tls.crt`, `tls.key` for checker management and `ca.crt` for checker servers. |
| `astro-router` | `astro-router-checker-client` | `tls.crt`, `tls.key` for checker health and `ca.crt` for checker servers. |
| `astro-router` | `astro-router-control-tls` | `tls.crt`, `tls.key` for the control Service DNS name and `client-ca.crt` for API clients of router control. |
| `astro-router` | `astro-api-tokens` | `operator` and `viewer` each hold an independent bearer token, for example 32 random bytes encoded as hexadecimal. |
| `astro-router` | `astro-api-ingress-tls` | Kubernetes TLS Secret containing `tls.crt` and `tls.key` for the public hostname. |

On the isolated cluster, wait for both Deployments and check the [public status verification](../../scripts/k3s/README.md#verify-https-management). Confirm that API Pods can reach checker management, control Pods can reach health, and relay Pods cannot reach either listener. Verify the dedicated router control client from an API test Pod against `GET /servers/factory` and `GET /servers/second`. Check that an unrelated certificate fails the TLS handshake. Keep test credentials and in-cluster probes outside the installed manifests.

### Verify operator access

Use astro-api v0.1.0 or later, which supports [caller discovery](../../docs/SPEC.md#authenticated-caller-discovery). The existing `/api` prefix already covers `GET /api/me`. Leave all checker and control Services private. Use the site's trusted ingress hostname, CA and a private local token file.

```sh
astroctl auth login --url https://astro.example.test --token-file /secure/viewer --ca /secure/ingress-ca.crt
astroctl auth status
astroctl list
astroctl auth logout
```

In the example configuration, expect only `factory` with `view` and no cluster grants, even with both games stopped. Verify that invalid credentials return `401` and a denied read of `second` returns `403`. Run the [two-server HTTPS checks](../../scripts/k3s/README.md#verify-https-management) with running games to validate the checker path separately. Logout removes local profile data. Revoke access by rotating or removing the credential and updating the API deployment.

## Single-controller lifecycle

Use `deploy/k3s/overlays/single-node-lifecycle` to enable the [single-controller lifecycle contract](../../docs/SPEC.md#single-controller-lifecycle). Start with the [HTTPS management](#https-management) prerequisites and images that implement public lifecycle requests, checker actions and router reconciliation. Use the [lifecycle API configuration](overlays/single-node-lifecycle/config.json) for this overlay, including your selected registration IDs, bearer grants and the private router control origin. Supply the additional `astro-api-control-client` Secret in `astro-router` with the dedicated control client's `tls.crt` and `tls.key`, plus the router server trust bundle in `ca.crt`.

For a fresh installation on an isolated cluster, create the namespaces, seed the controller records, provision the Secrets and then verify the full render. Apply the selected overlay with the approved images and hostname.

```sh
kubectl --context "$TEST_CONTEXT" apply -f deploy/k3s/base/namespaces.yaml
astroctl cluster bootstrap --apply --context "$TEST_CONTEXT"
kubectl --context "$TEST_CONTEXT" apply --dry-run=server -k deploy/k3s/overlays/single-node-lifecycle
```

The bootstrap reads the [static registry](base/management/registry.json). It creates missing `astro-router-state-{server}` ConfigMaps with automatic intent and empty operation history. The controller owns updates to these records. Keep them outside declarative apply and pruning so explicit stops, maintenance and accepted operations survive configuration changes. If an established record disappears, restore it from the latest verified backup with the controller quiesced. Inspect the live workload and confirm the desired state before resuming reconciliation.

Run one controller replica. Its Deployment uses `Recreate` to shut down the old controller before a rollout starts its replacement. Applying a configuration change to an existing deployment must preserve the live game replica counts. Use the [lifecycle exercise](../../scripts/k3s/README.md#verify-lifecycle-on-a-test-cluster) to verify the single-node flow.

## Provisioning registry schema

The optional [AstroneerServer CRD](registry/astroneerserver.yaml) implements the [v1alpha1 registration schema](../../docs/SPEC.md#astroneerserver-v1alpha1). Install it separately on a disposable K3s cluster with the `astro-servers` namespace. Existing static overlays remain independent. This step grants no permissions and leaves provisioning disabled.

```sh
kubectl --context "$TEST_CONTEXT" apply -k deploy/k3s/registry --dry-run=server
kubectl --context "$TEST_CONTEXT" apply -k deploy/k3s/registry
kubectl --context "$TEST_CONTEXT" wait --for=condition=Established   crd/astroneerservers.games.astroneer-cluster.github.io --timeout=60s
```

Run the [registration schema verification](../../scripts/k3s/README.md#verify-the-provisioning-registry) before testing any controller. Registration writers must target `astro-servers`, and readers must check the namespace and Kubernetes-assigned UID. The schema checks the name and immutable request fields. Kubernetes compares `acceptedAt` as an RFC 3339 instant, so an equivalent time zone offset represents the same acceptance time. Update operation progress through the status subresource.

Keep the CRD and its registrations out of application pruning. Removing the CRD deletes its registration history. Provisioning also requires the reservation inventory, approved workload templates, restricted service accounts and admission policies. Keep it disabled until those checks pass.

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
