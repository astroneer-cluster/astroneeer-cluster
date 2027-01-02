# Kubernetes deployment guides

Use the [K3s templates](k3s/README.md) for a K3s site. For managed Kubernetes, start with the two static servers in the [lifecycle and relay overlay](k3s/overlays/single-node-lifecycle-relay/kustomization.yaml). These guides describe how to prepare a site overlay and test it on a fresh cluster. Cloud deployments and Steam joins still need live verification.

| Platform | Storage | Public game traffic |
| --- | --- | --- |
| [GKE Autopilot](gke-autopilot/README.md) | One Persistent Disk per world | Two regional IPv4 addresses and UDP LoadBalancer Services |
| [EKS Fargate](eks-fargate/README.md) | Two static EFS volumes | Two Network Load Balancers with IP targets |

Both examples use one API, one controller and one relay. The game and checker share a Pod. The servers start at zero replicas and an authenticated operator starts each world. The examples cover static registrations. For API-created servers, the [admission policy](k3s/base/provisioning/admission-policy.ts) also needs a provider-specific storage rule and an approved template.

## Prepare the site

Run the examples from the repository root in a Bash shell with kubectl, Python 3 and PyYAML. Use a private checkout for site files. Keep keys, tokens, worlds and backups outside the repository.

Create a directory under `deploy/` for your site. Set `SITE` to that directory and `CTX` to the new cluster's exact kubeconfig context. Start its `kustomization.yaml` with the following common settings. Replace each digest placeholder using the corresponding release notes. Kustomize applies the checker image to both the init container and the sidecar.

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../k3s/overlays/single-node-lifecycle-relay
images:
  - name: astro-api
    newName: ghcr.io/astroneer-cluster/astro-api
    digest: sha256:API_DIGEST
  - name: astro-router
    newName: ghcr.io/astroneer-cluster/astro-router
    digest: sha256:ROUTER_DIGEST
  - name: astro-checker
    newName: ghcr.io/astroneer-cluster/astro-checker
    digest: sha256:CHECKER_DIGEST
  - name: ghcr.io/birdhimself/astroneer-server
    newName: ghcr.io/astroneer-cluster/astroneer-game-server
    digest: sha256:GAME_DIGEST
configMapGenerator:
  - name: astro-router-registry
    namespace: astro-router
    behavior: merge
    files: [registry.json]
  - name: game-launcher
    namespace: astro-servers
    files: [launcher.toml]
patches:
  - path: factory.yaml
  - path: second.yaml
```

Copy [registry.json](k3s/base/management/registry.json) and [launcher.toml](k3s/base/game-config/launcher.toml) into the site directory. Replace the two example IPs with the allocated addresses. Keep the server IDs and listener ports aligned with the [relay Services](k3s/base/relay/ingress.yaml).

| Server | Advertised endpoint | Relay listener | PVC |
| --- | --- | --- | --- |
| factory | Factory IPv4, UDP 8777 | 18777 | saved-factory-0 |
| second | Second IPv4, UDP 8777 | 18778 | saved-second-0 |

Create `factory.yaml` as below. Copy it to `second.yaml` and change the StatefulSet name and public IP. The game launcher uses the advertised address even when the outbound NAT address differs. The [project launcher](https://github.com/astroneer-cluster/astro-game-server/blob/main/docs/SPEC.md) handles SIGTERM as PID 1. Keep the 120-second termination grace period and the existing checker and storage mounts.

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  namespace: astro-servers
  name: factory
spec:
  template:
    spec:
      volumes:
        - name: launcher
          configMap:
            name: game-launcher
      containers:
        - name: game
          command: [/bin/bash, -ec]
          args:
            - |
              cp /config/launcher.toml /astrotux/launcher.toml
              exec /usr/local/bin/astro-game-launcher serve
          env:
            - name: ASTRO_PUBLIC_IP
              value: "FACTORY_IPV4"
            - name: ASTRO_PORT
              value: "8777"
          volumeMounts:
            - name: launcher
              mountPath: /config
              readOnly: true
```

Add the provider patches from the chosen guide. Set CPU, memory and ephemeral storage requests for each container using measurements from a test run. Include the Steam download and Wine prefix in the game container's storage budget. Allow DNS, HTTPS, Steam and PlayFab traffic from the game Pod. Keep the checker and RCON private.

## Check and apply a fresh site

The [local checker](check-cloud.py) renders the overlay with kubectl. It checks image pins, storage class, retention, initial replicas, Ingress class and UDP mappings. It exits with a nonzero status on failure. It cannot verify cloud resources, certificates, security rules or game readiness.

```bash
python3 deploy/check-cloud.py "$PROVIDER" "$SITE" || exit 1
kubectl --context "$CTX" get namespaces
```

Set `PROVIDER` to `gke` or `eks`. Confirm the context, cluster endpoint and namespaces before the first write. Stop if the target already hosts a site.

```bash
kubectl --context "$CTX" apply -f deploy/k3s/base/namespaces.yaml
```

Create the [checker and management Secrets](k3s/README.md#https-management) using the Service DNS names and separate client CAs. Also create `astro-api-control-client` in `astro-router` with the control client's `tls.crt`, `tls.key` and router server trust bundle `ca.crt`. Use the provider's public TLS configuration. Seed the controller records with the [bootstrap command](k3s/README.md#single-controller-lifecycle) if the installed astroctl bundle contains the same two server IDs. Otherwise create the records directly on the fresh cluster.

```bash
for server in factory second; do
  kubectl --context "$CTX" -n astro-router create configmap "astro-router-state-$server" \
    --from-literal="state.json={\"server_id\":\"$server\",\"intent\":\"automatic\",\"operations\":[]}"
done
```

Use one bootstrap method. Keep these records outside the overlay. Finish provider storage preparation before applying the site.

```bash
kubectl --context "$CTX" apply --dry-run=server -k "$SITE" || exit 1
kubectl --context "$CTX" apply -k "$SITE"
kubectl --context "$CTX" -n astro-router get deployments,services,ingress
kubectl --context "$CTX" -n astro-servers get statefulsets,pvc
```

The full overlay sets both game replica counts to zero. For later updates, preserve the live replica counts and update one stopped world at a time.

## Restore and verify

For a new world, initialize the WindowsServer INIs with the project launcher's `configure --initialize-rcon` command. For a migration, save and gracefully stop the source world, verify that the old process has exited and back up `Astro/Saved` outside the cluster. Restore one world at a time.

At zero replicas the StatefulSets do not create the claims. Create both PVCs before initialization, matching the rendered claim template's class, access mode and size. For EKS also set `spec.volumeName` as described in the [EFS guide](eks-fargate/README.md#reserve-world-storage). This example is for GKE. Repeat it with `saved-second-0`.

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: saved-factory-0
  namespace: astro-servers
spec:
  storageClassName: standard-rwo
  accessModes: [ReadWriteOnce]
  resources:
    requests: {storage: 10Gi}
```

Use a temporary Pod with the same pinned game image. Its command overrides the game entrypoint. On EKS, assign the restore Pod a security group that can mount EFS. Replace the claim name for the second world.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: world-restore
  namespace: astro-servers
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  securityContext: {runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000}
  containers:
    - name: restore
      image: ghcr.io/astroneer-cluster/astroneer-game-server@sha256:GAME_DIGEST
      command: [sleep, "3600"]
      volumeMounts:
        - {name: saved, mountPath: /storage}
  volumes:
    - name: saved
      persistentVolumeClaim: {claimName: saved-factory-0}
```

Create the temporary Pod with `kubectl --context "$CTX" create -f restore.yaml`. Restore the **contents** of `Astro/Saved` into `/storage/world`. Keep `/storage/checker` separate. Set `PUBLIC_IP` to the selected world's public IPv4 in the operator shell. Add `--initialize-rcon` for a new world. For an existing world, this command preserves the RCON password.

```bash
kubectl --context "$CTX" -n astro-servers exec world-restore -- \
  /usr/local/bin/astro-game-launcher configure \
  --config-dir /storage/world/Config/WindowsServer \
  --public-ip "$PUBLIC_IP" --public-port 8777
```

Verify the files and permissions, then run `kubectl --context "$CTX" -n astro-servers delete pod world-restore --wait=true` before starting the game. For a rollback, stop the destination first and retain the source PVC and verified backup. [World migration](../docs/design/kubernetes-multinode.md#world-storage)

1. Check the public TLS certificate and both load balancer addresses. Verify that an invalid token returns 401 and the viewer cannot read `second`.
2. Start both servers through the [authenticated lifecycle API](../docs/SPEC.md#single-controller-lifecycle). Confirm checker readiness, the world names and PlayFab registration. Join both addresses from external Steam clients.
3. Save a distinct change in each world. Stop and restart `factory`, then replace its Pod on the test cluster. Verify the same claim and saved change after each operation. Check that `second` stays connected throughout.
4. Test denied traffic from an unrelated Pod to the checker, controller and games. Record the cluster version, image digests, startup time, external join results and recovery results separately from the local checks.
