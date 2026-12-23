# Static UDP relay

The optional `single-node-relay` and `multi-node-relay` overlays add one private relay to the corresponding [management deployment](../../README.md#https-management). The relay reads the [same static registry](../management/registry.json) as control, binds its two private UDP listeners and resolves the [game Services](../../../../docs/SPEC.md#game-routing-and-storage). Keep their DNS names and addresses stable while flows are active. Drain the old assignment before reusing a listener, address or Service for another world.

| Ingress Service in `astro-router` | Service UDP port | Private listener | Destination in `astro-servers` |
| --- | --- | --- | --- |
| `factory-relay` | 8777 | 18777 | `factory-game:8777` |
| `second-relay` | 8777 | 18778 | `second-game:8777` |

The supplied Services have distinct cluster IPs. The network policy accepts only UDP from Pods in `astro-router` labeled `app.kubernetes.io/name=astro-game-ingress`. An ingress Pod can use that label to run a private round-trip check. The relay has its own ServiceAccount and does not mount a Kubernetes API token. Retain `publishNotReadyAddresses: true` on game Services so the launcher's startup UDP checks can reach the Pod while the world loads.

## Single-node lifecycle and relay test

Use `deploy/k3s/overlays/single-node-lifecycle-relay` on a disposable test cluster to exercise HTTPS lifecycle and private UDP in the same deployment. It inherits the lifecycle overlay, so the API has its control client secret mount, there is one lifecycle controller and the same registry feeds both control and relay. The two relay Services remain `ClusterIP`. Prepare the controller state and test secrets using the [single-controller instructions](../../README.md#single-controller-lifecycle) and substitute this overlay in the render, dry-run and apply commands.

```sh
kubectl kustomize deploy/k3s/overlays/single-node-lifecycle-relay
kubectl --context "$TEST_CONTEXT" apply --dry-run=server -k deploy/k3s/overlays/single-node-lifecycle-relay
```

The simulated games must serve both the UDP echo described below and RCON responses that the checker can use to confirm readiness. Start `second` and wait for its checker to report ready. Keep `factory` stopped before running the [HTTPS lifecycle exercise](../../../../scripts/k3s/README.md#verify-lifecycle-on-a-test-cluster), and use `--factory-down` before and after the exercise. Run a separate authenticated `factory` start to sample UDP as soon as the game endpoint appears and again after checker readiness. Confirm that `second` continues replying from its assigned address while `factory` is stopped or its Pod is replaced.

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

For simulation, run two test game containers that bind UDP 8777 and reply to each datagram with their server ID, a colon and the original bytes. Launch a Node.js 24 client Pod with astroctl 0.2+ installed named `udp-test` in `astro-router` with the `astro-game-ingress` label described above. From the cluster repository run the [probe](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/src/exercises/verify-relay.ts) in that Pod. Each of four concurrent clients checks payload isolation and the return address on both routes.

```sh
kubectl --context "$TEST_CONTEXT" -n astro-router exec -i udp-test -- \
  astroctl lab verify-relay
```

Stop only the simulated `factory` backend and repeat with `astroctl lab verify-relay --factory-down` to check that its datagrams receive no replies while the `second` route works. Restore the first backend and repeat the normal check. Record startup packet loss during Pod and endpoint replacement. Repeat as soon as the game Service endpoint is available and confirm the checker can still report `starting` while UDP flows. To exercise one shared IP, add a test ClusterIP Service selecting the same relay with UDP 8777 targeting `factory` and UDP 8778 targeting `second`. Run with `astroctl lab verify-relay --shared <test-service-name>`.

Before a public rollout, verify the launcher's network probe while the game loads, fresh checker readiness, simultaneous PlayFab registrations, and two Steam clients entering the correct worlds. Record when a stopped server first receives a datagram and whether the client retries. Keep authenticated or always-on startup until those observations establish support for connection-triggered startup. [Routing and lifecycle tests](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/server-routing-and-lifecycle.md#verification-results-and-remaining-tests)

For each public test, record the game, launcher and Steam builds, both approved IPv4 addresses and the intended world for each address. Record the following events with a common time reference.

| Observation | Evidence |
| --- | --- |
| Known running world | An external Steam connection reaches the expected world. The received UDP source is the assigned `IP:8777`. This establishes that the test capture sees client traffic. |
| Stopped or unregistered world | Confirm the server's state and current PlayFab registration status. Begin observation before requesting a join. Record the first datagram and subsequent attempts or the observation window with no datagram. Run separately with a retained listing if the client can still select one. |
| Manual start and join | Record the authenticated start, backend endpoint, first successful launcher probe, current checker readiness, PlayFab registration and external Steam retry. Record whether the retry was automatic or operator-initiated and whether it reached the intended world. Check that the other registration and world stay available. |

Record observation timestamps and outcomes in [cluster #5](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5) and link the stopped or unregistered test in [router #10](https://github.com/astroneer-cluster/astro-router/issues/10). Keep client captures and test credentials outside Git.
