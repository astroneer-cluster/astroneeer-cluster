# Verify provisioning on an isolated cluster

Use a disposable single-node K3s cluster with the provisioning overlay and separate test certificates, slots, and claims. Keep the site inventory, router registry, and approved template together. The mock phase can use documentation IPv4 endpoints because it probes the private origin Services. External acceptance uses distinct test tunnels and a test agent. Keep existing production firewall rules and retained volumes outside both environments.

## Mock cluster

1. Record the source commits and image digests. Build the production release images for `astro-api`, `astro-router`, and `astro-checker`. For the mock-only site, build and import `scripts/k3s/provisioning-game` and pin the imported digest in the staged approved template. Keep the same init, Services, checker sidecar, listener ports, storage, and policy. The fixture loads its port and RCON settings from the PVC and replies to UDP with its world identity.
2. Verify the cluster's `kube-system` UID and explicitly select its kubeconfig and context. Prepare the namespaces, schema, isolated TLS credentials, static routes, test origins, and scoped certificate issuer. Run the isolated server dry-run before applying the reviewed site. Use only prewired fixture slots in the allocation allowlist.
3. Run two separate scenarios. Configure one approved free slot for `last-slot`, then use a fresh inventory in a disposable fixture with two approved free slots for `two-worlds`. Two API replicas should serve the management ingress. Give the operator cluster create permission. For the optional stop/restart verification, give it operate on the two chosen test IDs. Start a dedicated mock UDP probe Pod with Node.js 24 on PATH in `astro-router` allowed to reach the test origin ports and denied access to management listeners.

```sh
astroctl lab verify-provisioning \
  --kubeconfig "$TEST_KUBECONFIG" --context "$TEST_CONTEXT" \
  --kube-system-uid "$TEST_CLUSTER_UID" --host astro.example.test \
  --ca "$TEST_PKI/server-ca.crt" --operator "$TEST_PKI/operator.token" \
  --viewer "$TEST_PKI/viewer.token" --scenario two-worlds --slot slot-03 --slot slot-04 \
  --server provisioning-first --server provisioning-second \
  --probe-pod provisioning-udp-probe --verify-lifecycle --verify-checker
```

For the last-slot race, use `--scenario last-slot --slot slot-03`. The script checks same-key contention, different-key conflict, scope and request validation, replay after API replacement, terminal status, actual inventory ownership, claim/Pod identity and preservation of unrelated reservations. In the single-slot case the losing operation must end at `reserve_endpoint` with `no_ingress_slot` and produce no game resources. With a probe Pod it also asserts that each origin replies only from its own mock world. Optional lifecycle verification checks no forwarding while each world is stopped, then the same PVC and route after restart. For Direct v1, supply `--profile direct-v1` and use origins named `<slot-id>-relay` on UDP 8777 in the test fixture.

Collect the JSON summary on exit, deploy and rollout timestamps, and Kubernetes observations for each injected failure. Verify interrupted reservation commits and startup response loss against the same UID and operation. Replace a relay, withhold one relay acknowledgement, let a snapshot expire, and replace the control leader while a start is pending. Record the interval in which installation is pending and the fresh acknowledgements that return it to installed. Keep logs for delayed or denied admission, conflicting or Pending claims, missing backends, replaced game containers and stale checker samples. A passing smoke run covers its recorded steps only.

### Stage replacement and retained-claim failure

Run `astroctl lab verify-provisioning-recovery` on a fresh mock fixture with two free slots and two authorized, unused `provisioning-*` server IDs. It uses the same ingress, context, cluster UID, token and UDP probe arguments as the two-world exercise. The test installs temporary admission gates scoped to the chosen registrations. The gates hold progress after a reservation, after resource preparation, before initial start, and after the Router operation ID has been recorded. At each gate it replaces all API Pods and verifies the same public receipt and durable Kubernetes identities. Use an API Deployment with at least two replicas.

The second registration reaches first start and binds its claim. The test temporarily invalidates the dedicated origin Service and requires a terminal `route_rejected` result with the same registration, slot, route revision, StatefulSet and bound PVC. It restores the Service and verifies the failure remains terminal after API replacement and same-key replay. Collect the JSON summary and leave the test claims available for inspection. Do not connect this fixture to external tunnels or reuse its inventory for production.

Verify both dynamic public checker reads through the ingress. Give the test operator an explicit per-server grant and leave the unrelated viewer ungranted for the dynamic IDs. Check authenticated `status` and `players` for the correct world, `401` without credentials and `403` for the unrelated viewer.

Use the [response gate](#recovery-after-a-lost-first-start-reply) for a committed first start whose reply never reaches the API. A rollout after a recorded first start covers a different failure window.

### Admission denial and an existing foreign claim

Use [verify-provisioning-failures.ts](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/src/exercises/verify-provisioning-failures.ts) with a disposable `k3d-astroneer-provisioning-*` context, a seeded legacy `factory` ID and two unused operator-managed IDs. Reserve two free slots and keep other allocators idle. Use the same credentials as above. The operator needs create and per-server operate grants. The viewer must have neither grant for these IDs.

```sh
for scenario in deny foreign-pvc; do
  astroctl lab verify-provisioning-failures \
    --kubeconfig "$TEST_KUBECONFIG" --context "$TEST_CONTEXT" \
    --kube-system-uid "$TEST_CLUSTER_UID" --host astro.example.test \
    --ca "$TEST_PKI/server-ca.crt" --operator "$TEST_PKI/operator.token" \
    --viewer "$TEST_PKI/viewer.token" --scenario "$scenario" \
    --server "provisioning-$scenario" || exit 1
done
```

The verifier holds the reservation stage to check polling, active replay and lifecycle conflicts. One case denies creation of the selected StatefulSet by the API ServiceAccount. The other creates a deliberately unbindable, unowned PVC with the expected name. Both retain the registration and its slot for inspection. The verifier removes its temporary admission policies on normal exit and leaves storage untouched. After interruption, inspect the fixture policies and bindings before retrying with new IDs. Keep the results private.

## External acceptance

### Configure each Playit slot

1. In the Playit dashboard, assign one preallocated UDP port to each free slot and select the existing agent for the target cluster. Use the test agent and its own account allocations for isolated external verification. Retain the existing agent identity and private Secret during a production rollout.
2. Set the tunnel origin IP to the private IPv4 ClusterIP of that slot's relay origin Service in `astro-router`. Set the origin UDP port to the public port allocated by Playit. Choose `None` for PROXY protocol. For example, a slot allocated UDP 35769 keeps 35769 through the origin Service, router listener, game Service, game process and PlayFab advertisement.
3. Assign the firewall that allows the intended client networks and verify access from allowed and denied networks. Record the tunnel UUID, public IPv4 and UDP port, origin Service name and port, and slot ID in the reviewed site inventory and matching router origin map. Add only the approved free slot IDs to `playit_slots`. Keep provider credentials separate from the inventory. [Static site procedure](../guides/static-playit-site.md)

Use approved dedicated game images and test PVCs. Request both worlds through the API. Verify distinct registrations, routes and claims, then record local readiness, external UDP and the published PlayFab endpoint for each world. For P-6, use World A as the representative gameplay restoration test. Join through Steam, save a recognizable construction, stop and restart the world to replace its Pod, then rejoin to confirm the construction on the original PVC. On World B, verify the server connection and confirm its separate save files persist across stop and restart.

Record firewall allow and deny evidence and the launcher network verification. Static site evidence and mock UDP inside the cluster are separate test results.

Record which gates passed and which remain open before any enablement decision. Keep test credentials, raw logs containing identities, and world files out of Git. Follow [provisioning recovery](../SPEC.md#recovery-and-acceptance) during cleanup.

## Direct relay verification

Use the [isolated verification procedure](#mock-cluster) with the single-node Direct profile, `--profile direct-v1`, both test slot IDs, `--verify-checker`, `--verify-lifecycle` and a probe Pod carrying the trusted game ingress label. First confirm two successful starts, distinct bound claims and UDP world identities, followed by a stop and restart of each world on its original claim. The probe must lose the stopped world's replies while the other stays reachable. Confirm that the ingress probe cannot connect to either checker port or Pod RCON.

To verify relay eligibility across nodes while keeping the original local storage profile, add a second disposable K3s node with the taint `astro-relay-test=true:NoSchedule`. Import the same router image on both nodes. Keep games, controller, credentials and claims on the original node. In the staged test Deployment only, give the two relay replicas this Pod scheduling configuration.

```yaml
tolerations:
  - {key: astro-relay-test, operator: Equal, value: "true", effect: NoSchedule}
affinity:
  podAntiAffinity:
    requiredDuringSchedulingIgnoredDuringExecution:
      - labelSelector:
          matchLabels: {app.kubernetes.io/name: astro-router-relay}
        topologyKey: kubernetes.io/hostname
```

Verify placement with `kubectl --context "$TEST_CONTEXT" -n astro-router get pods -l app.kubernetes.io/name=astro-router-relay -o wide`. For each Service, compare the ready, nonterminating Pod UIDs on its EndpointSlices with the two running relays. Through the API's test mTLS identity, read `GET /servers/{id}` from control for both worlds. Require `route.state=installed`, the expected revision, a common snapshot ID and exactly those two UIDs in `route.relay_pod_uids`. Probe both origin Services and each relay Pod directly on both numeric listeners. Check the reply address, payload and world ID.

Replace only the relay Pod on the additional node. Wait for a new Pod UID there, then repeat those checks. Require a new snapshot and acknowledgement by the replacement and the surviving relay. Verify unchanged registration, game Pod, claim, route revision and startup operation identities. This exercise leaves the game node running throughout. Perform separate [storage and controller recovery](../design/kubernetes-multinode.md) before enabling multi-node provisioning.

## Recovery after a lost first-start reply

This test covers a first start that the router committed while its reply never reached the API. Use the mock cluster with two API replicas and two free slots.

### Prepare the response gate

1. Run [provisioning-response-gate.ts](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/src/exercises/provisioning-response-gate.ts) in a dedicated Node.js 24 Pod with astroctl 0.2+ installed and private Service in `astro-router`. Use `app.kubernetes.io/name=provisioning-response-gate`, name the container `response-gate`, and set the command to `astroctl lab provisioning-response-gate --server provisioning-good --tls-dir /tls --state-dir /tmp/response-gate`. Mount test TLS materials read-only at `/tls`, and give the Pod a fresh writable state directory. Use the same name for the Pod and Service, `provisioning-response-gate`, and expose TCP 8443 internally.
2. Use a test server certificate and key (`tls.crt` and `tls.key`) for `provisioning-response-gate.astro-router.svc`. Supply the test API client trust bundle as `client-ca.crt`, the test Router server trust bundle as `ca.crt`, and a dedicated test Router client certificate and key as `client.crt` and `client.key`. Keep the test credentials out of Git and test output.
3. Allow API Pods to reach the gate on TCP 8443 and allow only the gate's fixture label to use the extra TCP 8443 ingress rule on the Router control Pods. Keep the existing Router Service and the gate off the public ingress. Set `router_control.url` in the disposable API deployment to `https://provisioning-response-gate.astro-router.svc:8443` and supply the test gate server CA to the API. The gate verifies the upstream Router certificate and requires a trusted client certificate downstream.

### Capture the recovery evidence

Use the existing [recovery verifier](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/src/exercises/verify-provisioning-recovery.ts) with `--response-gate-pod provisioning-response-gate`. Supply `--server provisioning-good` first and use a different fresh fixture ID for the second server. Keep the other recovery arguments. The gate forwards ordinary Router requests and holds the selected world's successful first-start responses after reading them from Router control. It closes those connections without sending the response to the API.

The verifier checks the Router slot ConfigMap for the committed first-start operation and verifies that the registration still has no `startupOperationId`. It replaces all API Pods with the gate closed and repeats those checks. It then releases responses and verifies that the first accepted reply after release carries the original Router operation ID, route revision and request key fingerprint. The final registration must record the same Router operation ID. The normal recovery checks still verify the retained claim, game Pod, checker access, and independent UDP paths. The JSON result includes `lost_initial_start_response` when the option is enabled.

Use fresh IDs, two free slots, and a fresh gate state directory for another run. If a run fails, keep the evidence and follow the [provisioning recovery procedure](../SPEC.md#recovery-and-acceptance). Keep the fault fixture outside production.

## Results

All checks ran on 2026-12-20 on disposable single-node K3s v1.35.5+k3s1 clusters. Game servers were simulated unless the row says otherwise. The full records are in the Git history of this page and in [#8](https://github.com/astroneer-cluster/astroneeer-cluster/issues/8).

| Check | Result |
| --- | --- |
| The API may create only the five approved resources at zero replicas | Passed |
| Authentication, replay and conflicts of create requests | Passed. The API accepts bearer tokens only. A session cookie alone returns `401`. |
| Contention for the last slot | Passed. The losing request ends with `no_ingress_slot` and creates no game resources. |
| Replacement of the API, the controller and the relay at each stage | Passed. The operation, the claim and the route revision stay the same. |
| Lost reply to the first start | Passed |
| Denied StatefulSet, foreign PVC, rejected route, stale checker, missing backend | Passed. Each case fails with its error code and keeps the claim. |
| A Pod that cannot be scheduled | Passed. The API reports `provisioning_timeout` after the 15-minute deadline. |
| Direct profile with relays on two nodes | Passed inside the cluster |
| Two Playit worlds with the real game | Passed. Both registered with PlayFab and received external UDP. A player saw the saved construction again after the Pod was replaced. |
| External check of the earlier launcher | Open. The firewall blocked the external checker. |
| Direct with public addresses and Steam clients | Open |
| Templates with our game image | Open ([#49](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49)) |
| Failure of a game node with replicated storage | Open ([#42](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42)) |

Isolation of two worlds ([#4](https://github.com/astroneer-cluster/astroneeer-cluster/issues/4)) and play in both at the same time ([#5](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5)) also passed on 2026-12-20. Repeat them with the [two-world procedure](live-worlds.md) after a change to routing or storage.

## Production activation

Keep dynamic provisioning disabled in production until the open checks pass. The API reports success once the route is installed and the game is ready inside the cluster. It does not prove that players can join from outside.

Before you enable the Direct profile, check the public IPv4 mappings and joins with real clients. Keep the multi-node preview inactive until its storage provider proves that a previous writer is excluded, the same claim attaches again and an external backup can be restored after a real node failure.
