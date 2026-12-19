# K3s Deployment Configuration

Keep common resources in `base/` and single-node or multi-node differences in the corresponding `overlays/` directory. The current Kustomize overlays render the `astro-router` and `astro-servers` namespaces.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
```

The common layer will add the game StatefulSets, the checker's internal Services, and the router controller's RBAC and NetworkPolicy. The single-node overlay will use persistent local storage. The multi-node overlay will use attachable CSI volumes and distribute workloads across nodes. See the [integrated SPEC](../../docs/SPEC.md) and [multi-node design](../../docs/kubernetes-multinode.md) for game image, public IP and UDP port, and retention verification criteria.

The planned provisioning deployment installs the `AstroneerServer` CRD, precreates the endpoint reservation ConfigMap, and binds the `astro-api` ServiceAccount to a Role in `astro-servers`. The overlays configure approved images, admission policy, storage, and preallocated ingress IPs mapped to relay listeners. `astro-api` creates the per-server resources at runtime. [Dynamic server provisioning](../../docs/SPEC.md#dynamic-server-provisioning)
