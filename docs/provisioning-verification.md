# Isolated verification for Playit provisioning

Use a disposable single-node K3s cluster with the provisioning overlay and separate test certificates, slots, and claims. Keep the site inventory, router registry, and approved template together. The mock phase can use documentation IPv4 endpoints because it probes the private origin Services. External acceptance uses distinct test tunnels and a test agent. Keep existing production firewall rules and retained volumes outside both environments.

## Mock cluster

1. Record the source commits and image digests. Build the production release images for `astro-api`, `astro-router`, and `astro-checker`. For the mock-only site, build and import `scripts/k3s/provisioning-game` and pin the imported digest in the staged approved template. Keep the same init, Services, checker sidecar, listener ports, storage, and policy. The fixture loads its port and RCON settings from the PVC and replies to UDP with its world identity.
2. Verify the cluster's `kube-system` UID and explicitly select its kubeconfig and context. Prepare the namespaces, schema, isolated TLS credentials, static routes, test origins, and scoped certificate issuer. Run the isolated server dry-run before applying the reviewed site. Use only prewired fixture slots in the allocation allowlist.
3. Run two separate scenarios. Configure one approved free slot for `last-slot`, then use a fresh inventory in a disposable fixture with two approved free slots for `two-worlds`. Two API replicas should serve the management ingress. Give the operator cluster create permission. For the optional stop/restart verification, give it operate on the two chosen test IDs. Start a dedicated mock UDP probe Pod in `astro-router` allowed to reach the test origin ports and denied access to management listeners.

```sh
python3 -B scripts/k3s/verify-provisioning.py \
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

Run `scripts/k3s/verify-provisioning-recovery.py` on a fresh mock fixture with two free slots and two authorized, unused `provisioning-*` server IDs. It uses the same ingress, context, cluster UID, token and UDP probe arguments as the two-world exercise. The test installs temporary admission gates scoped to the chosen registrations. The gates hold progress after a reservation, after resource preparation, before initial start, and after the Router operation ID has been recorded. At each gate it replaces all API Pods and verifies the same public receipt and durable Kubernetes identities. Use an API Deployment with at least two replicas.

The second registration reaches first start and binds its claim. The test temporarily invalidates the dedicated origin Service and requires a terminal `route_rejected` result with the same registration, slot, route revision, StatefulSet and bound PVC. It restores the Service and verifies the failure remains terminal after API replacement and same-key replay. Collect the JSON summary and leave the test claims available for inspection. Do not connect this fixture to external tunnels or reuse its inventory for production.

Verify both dynamic public checker reads through the ingress. Give the test operator an explicit per-server grant and leave the unrelated viewer ungranted for the dynamic IDs. Check authenticated `status` and `players` for the correct world, `401` without credentials and `403` for the unrelated viewer.

## External acceptance

### Configure each Playit slot

1. In the Playit dashboard, assign one preallocated UDP port to each free slot and select the existing agent for the target cluster. Use the test agent and its own account allocations for isolated external verification. Retain the existing agent identity and private Secret during a production rollout.
2. Set the tunnel origin IP to the private IPv4 ClusterIP of that slot's relay origin Service in `astro-router`. Set the origin UDP port to the public port allocated by Playit. Choose `None` for PROXY protocol. For example, a slot allocated UDP 35769 keeps 35769 through the origin Service, router listener, game Service, game process and PlayFab advertisement.
3. Assign the firewall that allows the intended client networks and verify access from allowed and denied networks. Record the tunnel UUID, public IPv4 and UDP port, origin Service name and port, and slot ID in the reviewed site inventory and matching router origin map. Add only the approved free slot IDs to `playit_slots`. Keep provider credentials separate from the inventory. [Static pilot procedure](playit-pilot.md)

Use approved dedicated game images and test PVCs. Request both worlds through the API. Verify distinct registrations, routes and claims, then record local readiness, external UDP and the published PlayFab endpoint for each world. For P-6, use World A as the representative gameplay restoration test. Join through Steam, save a recognizable construction, stop and restart the world to replace its Pod, then rejoin to confirm the construction on the original PVC. On World B, verify the server connection and confirm its separate save files persist across stop and restart.

Record firewall allow/deny evidence and launcher network verification. Separately verify [two-world data isolation](https://github.com/astroneer-cluster/astroneeer-cluster/issues/4) and [concurrent PlayFab registrations and Steam sessions](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5) with timestamps for both clients. Static pilot evidence and in-cluster mock UDP are separate test results.

Record which gates passed and which remain open before any enablement decision. Keep test credentials, raw logs containing identities, and world files out of Git. Follow [provisioning recovery](SPEC.md#recovery-and-acceptance) during cleanup.

## Isolated acceptance record

On 2026-12-20, the last-slot rerun and two-world exercise used disposable single-node K3s v1.35.5+k3s1 with simulated games, an actual checker sidecar, two API replicas and two relays. The runtime images were built from API `3d78444`, Router `5fd61d1` and the existing checker fixture. C#7 supplied the approved template, CRD, admission and issuer scopes. [Cluster infrastructure PR](https://github.com/astroneer-cluster/astroneeer-cluster/pull/37)

| In-cluster evidence | Result |
| --- | --- |
| Scoped admission | The actual API ServiceAccount could create the five approved resources with the StatefulSet at zero replicas. Thirteen alternate resource mutations were denied. The scoped issuer created and reused the correctly bound cert and readiness marker. Router scale outside the allowed range and after terminal failure was denied. |
| Last-slot race and durable intake | Same request key yielded one acceptance receipt. A different server ID lost the last-slot race at `reserve_endpoint/no_ingress_slot` and left no workload or config. API replacement preserved the winning operation and both terminal responses. The unrelated occupied slot kept its original UID, PVC, Pod and UDP response. |
| Bootstrap and fail-closed routing | The first run exposed empty K3s EndpointSlices with null port and endpoint lists. After the [Router fix](https://github.com/astroneer-cluster/astro-router/pull/23), both prepared registrations remained pending with zero eligible relays across API and controller replacement. |
| Two dynamic first starts and stop/restart | With two relays running, both registrations reached `succeeded/start_server`. Replacing the controller during first start retained the original Router operation ID. Both worlds had distinct claims and correct UDP replies. Stopping one world dropped that origin's traffic while the other served. Restart created a new game Pod UID on the original claim, with the same registration, provisioning operation and route revision. Final internal status showed fresh game readiness and two acknowledgements on the current snapshot. |
| Partial relay acknowledgement, expiry and replacement | Pausing one relay beyond its acknowledgement expiry produced `pending` while both EndpointSlice targets remained eligible and both games reported ready. Resuming restored the route. During a control outage both dynamic UDP paths expired. Control recovery and relay Pod replacement produced fresh snapshot evidence, the same route revisions and PVCs, and correct UDP responses. |

The mock runs used documentation endpoints and left `external_join=unverified`. Locked Rust tests separately simulate committed Kubernetes and initial-start replies lost in transit.

### Recovery matrix with final service images

On 2026-12-20 a fresh K3s v1.35.5+k3s1 Playit fixture ran API `47cb63e` (image index `bac502b7`) and Router `0d39544` (image index `bab4849b`) with two API replicas and simulated games. The verifier recorded complete API Pod replacement at `reserve_endpoint`, `prepare_resources`, `install_route` and `start_server`. The active receipt, registration UID, reservation binding, deadline, prepared resource UIDs and first-start ID held at their respective stages. The first world completed provisioning.

The second world reached first start and bound a separate PVC. Invalidating its origin mapping produced `route_rejected`. The original bound PVC, underlying volume, StatefulSet, route revision and operation survived. After origin restoration and a further API rollout, the same request replayed the terminal result and the failing route still dropped traffic. The first world kept answering UDP. Both worlds passed the public checker read and access checks. A separate rollout check on the earlier matrix fixture confirmed the final API returned `409` for a checker mutation on a failed registration and the retained PVC still contained the mock world's identity marker.

### Live Playit v2 acceptance

**World A and World B both completed the agreed P-6 single-node Playit v2 validation.** Each world had its own registration, route and retained PVC. Both registered with PlayFab and received external UDP.

World A satisfied the shared gameplay restoration criterion. The player rejoined through Steam 196 seconds after PlayFab re-registration and confirmed the saved construction after Pod replacement on the original PVC. World B passed the server connection and file retention checks across a restart. [Live evidence and acceptance scope](https://github.com/astroneer-cluster/astroneeer-cluster/issues/8)

## Production activation decision

Keep dynamic provisioning disabled in production. The readiness receipt verifies the installed route and local game readiness. Launcher checks before readiness, the dynamic firewall allow/deny matrix and the separate two-world checks remain open. Complete the remaining [recovery and failure cases](SPEC.md#recovery-and-acceptance), including API replacement after a lost initial-start response, before enabling provisioning.

The static Playit tunnel passed both the home-network allow and external deny checks. [Static firewall evidence](https://github.com/astroneer-cluster/orchestrator/issues/7#issuecomment-7878406412)

Direct v1 verification uses private origin Services. An operator must verify the deployed public IPv4 mappings and real client joins before enabling that profile. [Direct relay verification](provisioning.md#direct-relay-verification)

Keep the multi-node provisioning preview inactive until the approved replicated CSI profile proves previous-writer fencing, reattachment of the same claim, stable external routes and off-cluster restore under a real node failure. Two-node relay coverage verifies route delivery independently of workload and volume failover. [Multi-node recovery issue](https://github.com/astroneer-cluster/astroneeer-cluster/issues/6)
