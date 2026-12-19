# Static UDP relay

The optional `single-node-relay` and `multi-node-relay` overlays add one private relay to the corresponding [management deployment](../../README.md#https-management). The relay reads the [same static registry](../management/registry.json) as control, binds its two private UDP listeners and resolves the [game Services](../../../../docs/SPEC.md#game-routing-and-storage). Keep their DNS names and addresses stable while flows are active. Drain the old assignment before reusing a listener, address or Service for another world.

| Ingress Service in `astro-router` | Service UDP port | Private listener | Destination in `astro-servers` |
| --- | --- | --- | --- |
| `factory-relay` | 8777 | 18777 | `factory-game:8777` |
| `second-relay` | 8777 | 18778 | `second-game:8777` |

The supplied Services have distinct cluster IPs. The network policy accepts only UDP from Pods in `astro-router` labeled `app.kubernetes.io/name=astro-game-ingress`. An ingress Pod can use that label to run a private round-trip check. The relay has its own ServiceAccount and does not mount a Kubernetes API token. Retain `publishNotReadyAddresses: true` on game Services so the launcher's startup UDP checks can reach the Pod while the world loads.

## Site-specific public ingress

Use two approved ingress IPv4 addresses and a load balancer that supports separate VIPs on the same public UDP port. K3s ServiceLB consumes host ports, which can prevent a second Service from taking UDP 8777 on one host. Select a compatible controller before allocating either address. [K3s ServiceLB](https://docs.k3s.io/networking/networking-services#service-load-balancer) · [MetalLB address selection](https://metallb.io/usage/)

For example, a site using MetalLB can patch each private Service in its own overlay with these fields after assigning a specific address. Use the corresponding registered server's address for each patch.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: factory-relay
  namespace: astro-router
  annotations:
    metallb.io/loadBalancerIPs: "<approved factory IPv4>"
spec:
  type: LoadBalancer
  externalTrafficPolicy: Local
```

Add a site NetworkPolicy for the actual ingress source ranges and private UDP ports. Match each reserved address and public port in the router registry and the game's advertised settings. Verify the source address through the installed controller. On a shared IPv4 address, use distinct public ports such as 8777 and 8778 and route them to listeners 18777 and 18778 respectively.

## Acceptance

For simulation, run two test game containers that bind UDP 8777 and reply to each datagram with their server ID, a colon and the original bytes. Launch a Python 3.12 client Pod named `udp-test` in `astro-router` with the `astro-game-ingress` label described above. From the cluster repository run the [probe](../../../../scripts/k3s/verify-relay.py) in that Pod. Each of four concurrent clients checks payload isolation and the return address on both routes.

```sh
kubectl --context "$TEST_CONTEXT" -n astro-router exec -i udp-test -- \
  python - < scripts/k3s/verify-relay.py
```

Stop only the simulated `factory` backend and repeat with `python - --factory-down` to check that its datagrams receive no replies while the `second` route works. Restore the first backend and repeat the normal check. Record startup packet loss during Pod and endpoint replacement. Repeat as soon as the game Service endpoint is available and confirm the checker can still report `starting` while UDP flows. To exercise one shared IP, add a test ClusterIP Service selecting the same relay with UDP 8777 targeting `factory` and UDP 8778 targeting `second`. Run with `python - --shared <test-service-name>`.

Before a public rollout, verify the launcher's network probe while the game loads, fresh checker readiness, simultaneous PlayFab registrations, and two Steam clients entering the correct worlds. Record when a stopped server first receives a datagram and whether the client retries. Keep authenticated or always-on startup until those observations establish support for connection-triggered startup. [Routing and lifecycle tests](../../../../docs/server-routing-and-lifecycle.md#verification-results-and-remaining-tests)
