# GKE Autopilot

Prepare the [common site files](../README.md#prepare-the-site) under `deploy/gke-site`. This example uses a regional Autopilot cluster, two reserved IPv4 addresses and one zonal Persistent Disk per world. A zonal disk can reattach in its zone. For cross-zone recovery, design and test a regional disk configuration separately.

## Allocate a test cluster and addresses

Choose a billing-enabled Google Cloud project and a region with enough quota for the cluster, disks, addresses and load balancers. The following commands create billable resources in Seoul. Replace the project ID and check the returned context before proceeding.

```bash
export PROVIDER=gke SITE=deploy/gke-site
PROJECT=your-project-id
REGION=asia-northeast3
gcloud container clusters create-auto astro-test --project "$PROJECT" --region "$REGION"
gcloud container clusters get-credentials astro-test --project "$PROJECT" --region "$REGION" || exit 1
export CTX="gke_${PROJECT}_${REGION}_astro-test"
kubectl --context "$CTX" get storageclass standard-rwo
gcloud compute addresses create astro-factory astro-second --project "$PROJECT" --region "$REGION"
gcloud compute addresses list --project "$PROJECT" --filter='name=(astro-factory astro-second)'
```

Use the two regional external IPv4 addresses in the common registry and game patches. If the cluster uses private nodes, configure outbound internet access for Steam, PlayFab and image downloads. [Autopilot creation](https://cloud.google.com/kubernetes-engine/docs/how-to/creating-an-autopilot-cluster) · [Persistent Disk provisioning](https://cloud.google.com/kubernetes-engine/docs/concepts/persistent-volumes)

## Patch the site

Append the following entries to the existing `patches` list in `kustomization.yaml`. Use the same IP values as in the corresponding game patches. The existing named target ports select the correct listener on the shared relay.

```yaml
  - target:
      kind: StatefulSet
      namespace: astro-servers
      labelSelector: app.kubernetes.io/name=astroneer-game
    patch: |-
      - op: replace
        path: /spec/volumeClaimTemplates/0/spec/storageClassName
        value: standard-rwo
      - op: replace
        path: /spec/volumeClaimTemplates/0/spec/resources/requests/storage
        value: 10Gi
  - target: {kind: Service, namespace: astro-router, name: factory-relay}
    patch: |-
      - op: replace
        path: /spec/type
        value: LoadBalancer
      - op: add
        path: /spec/externalTrafficPolicy
        value: Local
      - op: add
        path: /spec/loadBalancerIP
        value: FACTORY_IPV4
  - target: {kind: Service, namespace: astro-router, name: second-relay}
    patch: |-
      - op: replace
        path: /spec/type
        value: LoadBalancer
      - op: add
        path: /spec/externalTrafficPolicy
        value: Local
      - op: add
        path: /spec/loadBalancerIP
        value: SECOND_IPV4
```

The example requests 10Gi per world. Increase the size in both the template and the initial PVC if the world and checker state need more space. With `WaitForFirstConsumer`, a new claim can remain Pending until the restore Pod mounts it. Check the bound PV's reclaim policy separately from StatefulSet retention. [GKE storage](https://cloud.google.com/kubernetes-engine/docs/concepts/persistent-volumes)

Set `loadBalancerSourceRanges` on each relay Service to the allowed player CIDRs. Replace the ingress rules in [relay-from-game-ingress](../k3s/base/relay/ingress.yaml) with matching `ipBlock` sources for UDP 18777 and 18778. Keep the default deny and the private checker rules. Verify the source address at the relay from an external test client. [LoadBalancer traffic policy](https://cloud.google.com/kubernetes-engine/docs/concepts/service-load-balancer) · [Dataplane V2 policies](https://cloud.google.com/kubernetes-engine/docs/how-to/network-policy)

## Publish the management API

Replace the [Traefik Ingress](../k3s/base/management/api.yaml) with a GKE external Ingress. Remove `ingressClassName` and set the annotation `kubernetes.io/ingress.class: gce` for GKE controller selection. Set the real DNS name and TLS certificate, keep the `/api` prefix and disable plain HTTP. Add the NEG annotation `cloud.google.com/neg: '{"ingress": true}'` to the API Service. [GKE Ingress selection](https://cloud.google.com/kubernetes-engine/docs/concepts/ingress)

Configure a BackendConfig health check against a Pod port that returns HTTP 200. The API's authenticated routes cannot serve this probe. One option is a small HTTP sidecar that checks the local API TCP listener on 8080 and returns 200 on its own health port only while the listener is available. Declare the port on the container and set the BackendConfig health check port and path explicitly. Attach the BackendConfig to the Service's `http` port. Replace `api-from-traefik` with ingress rules for the Google proxy and probe source ranges on the API and health ports. [GKE Ingress configuration](https://cloud.google.com/kubernetes-engine/docs/how-to/ingress-configuration) · [Ingress health checks](https://cloud.google.com/kubernetes-engine/docs/troubleshooting/ingress-health-checks)

## Verify

Run the [common checks and deployment](../README.md#check-and-apply-a-fresh-site). Check the assigned addresses, firewall rules, Pod events and disk binding before the [world tests](../README.md#restore-and-verify).

```bash
kubectl --context "$CTX" -n astro-router get svc factory-relay second-relay
kubectl --context "$CTX" -n astro-router describe ingress astro-api
kubectl --context "$CTX" -n astro-servers get events --sort-by=.lastTimestamp
kubectl --context "$CTX" -n astro-servers get pvc
```

Check resource requests after Autopilot admission. A standard Pod has a combined ephemeral storage request limit of 10GiB. Measure the Steam download and Wine startup before accepting the configuration. If startup exceeds that budget, prepare the game build on persistent storage and repeat the test. [Autopilot resource requests](https://cloud.google.com/kubernetes-engine/docs/concepts/autopilot-resource-requests)
