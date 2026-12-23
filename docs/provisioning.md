# Preallocated Direct and Playit provisioning on K3s

[Integrated sequence](SPEC.md#provisioning-sequence) · [Slot encoding](playit-endpoint-v2.md) · [Cluster infrastructure](https://github.com/astroneer-cluster/astroneeer-cluster/issues/7) · [Isolated acceptance](https://github.com/astroneer-cluster/astroneeer-cluster/issues/8)

## Choose a profile

| Overlay | Inventory and private ingress | Storage and rollout |
| --- | --- | --- |
| [Direct, single node](../deploy/k3s/overlays/single-node-direct-provisioning/kustomization.yaml) | [Direct v1](SPEC.md#direct-v1-workload-and-origin-binding), distinct IPv4 addresses on UDP 8777 | Retained `local-path` claims. Dynamic allocation and routing default off. |
| [Playit, single node](../deploy/k3s/overlays/single-node-playit-provisioning/kustomization.yaml) | [Playit v2](playit-endpoint-v2.md), one preallocated port across every hop | Retained `local-path` claims. Dynamic allocation, routing and agent default off. |
| [Direct, multi-node preview](../deploy/k3s/overlays/multi-node-direct-provisioning/kustomization.yaml) | Same Direct v1 contract | **Render only.** Uses `astro-worlds` on both static workloads and the dynamic template. API, controller and relay replicas are zero. Admission blocks dynamic scale-up on this class. |

Use separate disposable environments. Never apply one storage profile over another. StatefulSet claim templates are immutable. A shared inventory name does not make a provider transition safe. Keep registration UIDs, revision encodings and occupied slots intact.

For Direct, configure an independent forwarding rule per public IPv4 address. The examples use documentation addresses. They install private Services and NetworkPolicy only. Use a trusted ingress Pod labeled `app.kubernetes.io/name=astro-game-ingress` in `astro-router` to forward to those Services. Verify the real ingress and return path separately. The shared immutable `playit-game-config-v3` ConfigMap supplies the launcher and INI initializer for both providers. Direct deploys no Playit agent.

| Example slot | Public IPv4 and UDP | Private relay Service in `astro-router` | Numeric relay target | Game Service → Pod UDP |
| --- | --- | --- | --- | --- |
| `slot-03` | `192.0.2.3:8777` | `slot-03-relay:8777` | 18779 | 8778 → 8777 |
| `slot-04` | `192.0.2.4:8777` | `slot-04-relay:8777` | 18780 | 8777 → 8777 |

For the multi-node preview, keep writers and dynamic routes disabled. Supply an independently verified replicated CSI class with a single-writer guarantee. Before any activation, require controller support for that class, leader takeover, verified previous-writer fencing, same-claim reattachment, stable route and off-cluster restore. `ReadWriteOnce` alone cannot prove writer exclusion. Leave ambiguous attachments pending and preserve the claim. Follow the [multi-node exercise](kubernetes-multinode.md).

## Provider contracts

1. For Playit, the operator prewires a private Service, listener and one Playit tunnel per slot on the site's single agent. Confirm the tunnel UUID, agent ownership, public address, firewall, numeric origin address and identical UDP ports at every hop. Disable PROXY protocol. The writer has no provider credentials. Creating tunnels separately requires a supported provider interface and confirmed permissions.
2. Seed legacy bindings from the approved static registry. Keep the live inventory and per-slot state outside apply and pruning. Upgrade readers first. Freeze writers, compare inventories and retain every owner and binding on conditional update. A v1 registration revision includes the encoding version. Refuse automatic migration of v1 registration owners until an operator has verified a compatible revision transition. Record and review any such change offline. Re-read and confirm ownership after every ambiguous write.
3. The API leaves allocation off by default. With `reserve_endpoints` and a single approved list (`direct_slots` for v1 or `playit_slots` for Playit v2), find an existing UID and ID first. Otherwise bind just the first free allowlisted slot by ASCII ID. Exhaustion of a valid approved pool ends the operation with `no_ingress_slot` before resource creation. Recheck all inventory invariants, the owner and the registration UID after contention. `reconcile_servers` additionally requires `template_file` and router control. Close admission to new registrations with `allow_new_registrations=false` during recovery and preserve lookup.
4. API and validating admission share one immutable revision of `/etc/astro-provisioning/template.json`. It contains `revision` and an ordered `resources` array with a nonsecret ConfigMap, three Services and the zero-replica StatefulSet. Substitute `${SERVER_ID}`, `${UID}`, `${IPV4}`, `${PORT_TEXT}` in strings and replace the entire value `${PORT}` with the integer public and Pod port. In Direct templates `${GAME_SERVICE_PORT}` resolves separately to the integer game Service port. Use the current registration and verified slot as the only variable inputs. Require matching UID, selectors, digest-pinned images and commands, private Services, projected settings, exact mounts and retained local-path claim. Initialize the game's RCON password once on the volume. Preserve existing settings and saves on reboot.
5. A separate issuer validates the live registration and creates `{id}-checker-health-tls` with a certificate for `{id}-checker.astro-servers.svc` and a dedicated router client trust root. The issuer publishes `{id}-checker-ready` in `astro-servers` with ConfigMap data `registrationUid`, `secretName`, `dnsName` and `notAfter` (RFC 3339 UTC). Check this unexpired binding before marking resources prepared. Require a separate `checker-management-client-ca` trust root. Restrict Secret access to the issuer and approved mounts. Block adoption of unrelated objects.
6. A fail-closed validating webhook checks API creates against live UID, reservation and template. Check the parent StatefulSet and its identity on router scale requests. Keep zero or one replicas. Allow static scaling only for registered static IDs. Bind each role in the target namespace. Keep relay, game and Playit credentials separate. API and control lack Secret read, PVC mutation and RBAC writes.
7. Use `ROUTER_DYNAMIC_ROUTES_ENABLED` on both controller and relay. Map each approved slot to its private origin via `ROUTER_DYNAMIC_ORIGINS_FILE` entries with `slot_id`, `service` and numeric `port`. For Direct, include `direct_ipv4` matching the slot and upgrade relays before enabling Direct snapshots in control. Omit this field for Playit. Use dedicated relay client trust on TCP 8445 and verify peer IP, Pod name, UID and ServiceAccount. Provide the initial snapshot before relay readiness on TCP 8446. After atomic socket binding and swap, accept only current authenticated acknowledgements. Require every currently eligible Pod and at least one ready target. Invalidate acknowledgements on epoch, snapshot or membership changes and drop expired dynamic flows. [Router delivery](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md#relay-route-delivery)
8. Bootstrap `astro-router-slot-state-{slotId}` in `astro-router` with `data["state.json"]="{}"`. Give only control named get/update for this state. Persist the first start before scale with actor `astro-provisioner`, key `provision-start:<api-uuid>`, server, registration UID, slot, revision and operation IDs. Recover a lost response with the same key. Persist the returned `router-<uuid>` in `status.startupOperationId`. Bound startup by the original registration deadline of 15 minutes from the first persisted reservation worker observation. Compare an existing claim to the registration before scale. Record the bound claim UID at first mount and preserve it across Pod changes. Require fresh current-game readiness and renewed route confirmation before success. Keep external join unverified until a real Steam session is recorded.

The [first-start fixture](../scripts/k3s/fixtures/first-start.json) extends the [synthetic preflight](../scripts/k3s/fixtures/route-preflight.json) with two relay identities, partial/full/expired acknowledgements, one durable start and a Pod replacement on the same claim. Use it for tests only.

## Release boundary

Ship with all dynamic writers disabled. Before rollout, prove two fresh registrations in a disposable cluster, last-slot contention, recovery after each lost response or process replacement, and admission denials under actual ServiceAccounts. Verify two separate game saves, listener isolation, external UDP, launcher checks, concurrent PlayFab registration and Steam sessions. Record evidence for each test and overlay. Preserve the static agent and occupied slots when freezing dynamic operations. Follow [orphan recovery](SPEC.md#recovery-and-acceptance) for confirmed drain, previous-writer fencing, backup and separately authorized conditional release. Direct live acceptance and replicated-volume failover retain their independent release gates.

## Game hook revisions

The [game termination hook](../deploy/k3s/README.md#graceful-game-termination) is part of `playit-v2-3`, `direct-v1-single-3` and the inactive `direct-v1-multi-3` preview. Install its immutable ConfigMap from the base in `astro-servers` before admitting workloads. Keep the name suffix equal to the first 16 hexadecimal characters of the script's SHA-256 over LF-normalized source. Changes require a new name, new template revisions and matching API configuration and admission bundles. The ConfigMap is shared infrastructure and the API still creates five resources per registration.

Use these revisions on fresh sites. Existing sites must retain the previous API and admission bundle while registrations reference it. Replacing that bundle in place can prevent preparation or scaling because the registration's template revision is immutable and admission compares the complete StatefulSet. There is no automatic migration. Plan a separately verified cutover with writers quiesced, saved and backed-up worlds, preserved claims and slot ownership, and a tested rollback. Never relabel a retained claim or rewrite a registration to force a revision match.

## Prepare an isolated profile

Select a single-node profile in a **fresh staged checkout** on a disposable cluster. Each contains the static example registrations `factory` and `second` and two dynamic listener examples. Keep running installations outside its apply and prune scope. The profile extends the [single-controller deployment](../deploy/k3s/README.md#single-controller-lifecycle). It needs the CRD and state stores installed separately, Kubernetes validating admission policies and webhooks, working NetworkPolicy enforcement, local-path storage and credentials from separate test CAs. Supply `TEST_CONTEXT` and the independently verified disposable `kube-system` namespace UID as `TEST_UID`.

1. Freeze registration, reservation and scale writers. Render both base storage profiles and run the tests. Check that all site images can be pulled or imported by digest. The checker example pins the imported linux/amd64 manifest of the management-enabled checker. Replace site-specific local names and digests with verified artifacts, including the init containers. Use an independent version of `template.json` and matching `template_revision` whenever a deployed template changes. Never recycle an accepted revision while registrations depend on it. Stage a mock game on test volumes during internal checks.
2. Prepare `INVENTORY` as a reviewed JSON file with no dynamic owners and all legacy assignments from `REGISTRY`. The [v1](../scripts/k3s/fixtures/reservations.json) and [v2](../scripts/k3s/fixtures/reservations-v2.json) fixtures each contain a synthetic owner for parser tests. In a fresh test-only copy remove just the registration owner on `slot-03`. Prepare fresh test slots, omitting their owners. Match `origins.json`, origin Services, numeric relay ports, per-slot state Role resource names and both ingress and egress policies to those approved slots. Verify actual private ClusterIPs against the agent dashboard before using tunnels. Preserve the site's static agent paths. The webhook exempts `factory` and `second` from dynamic scale validation only because this sample registry owns those static names. Before staging another site, match that list and the static Roles to its exact static registry.
3. Install the [registry](../deploy/k3s/README.md#provisioning-registry-schema) and seed the static lifecycle records. Run the bootstrap first without `--apply`, review the comparison, then commit while writers are quiescent. It conditionally replaces a current ConfigMap and checks the result. Re-run from a fresh read after a conflict or lost response. It appends approved slots, preserves live bindings and refuses migration of a pool containing owned v1 registrations. Store inventory and slot state independently of the overlay.

```sh
profile=deploy/k3s/overlays/single-node-direct-provisioning  # or single-node-playit-provisioning
# Run npm test from the source repository before staging this profile.
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
kubectl kustomize deploy/k3s/overlays/multi-node-direct-provisioning
kubectl kustomize "$profile"
kubectl --context "$TEST_CONTEXT" apply -f deploy/k3s/base/namespaces.yaml
kubectl --context "$TEST_CONTEXT" apply --dry-run=server -k deploy/k3s/registry
kubectl --context "$TEST_CONTEXT" apply -k deploy/k3s/registry
astroctl cluster bootstrap --apply --context "$TEST_CONTEXT"
astroctl cluster reservations --context "$TEST_CONTEXT" --registry "$REGISTRY" --inventory "$INVENTORY"
astroctl cluster reservations --context "$TEST_CONTEXT" --registry "$REGISTRY" --inventory "$INVENTORY" --apply
```

4. In `astro-router`, supply `astro-admission-tls` (`tls.crt`, `tls.key`) with SAN `astro-admission.astro-router.svc`. Patch the staged webhook's `clientConfig.caBundle` with the base64 PEM trust root. The repository profile supplies no site CA. In the same namespace provision `astro-relay-client` (`tls.crt`, `tls.key`, server trust `ca.crt`) and `astro-relay-client-ca` (`client-ca.crt`, dedicated relay trust). The control server uses its existing certificate for both listeners. Configure the existing checker trust and API credentials. Keep the API, relay and control Deployments stopped during policy setup. Run `kubectl --context "$TEST_CONTEXT" apply --dry-run=server -k "$profile"`. Install webhook credentials, Service, read permissions and Deployment first. Bind the validating webhook and zero-or-one policy before granting dynamic writer Roles. Verify an unapproved request returns an explicit admission denial. Transport or trust errors block activation.
5. Run [the issuer](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/src/provisioning.ts) with OpenSSL 3+ on the PATH and an owner-only signing key under a dedicated kubeconfig for `system:serviceaccount:astro-router:astro-checker-issuer`. Use a protected signing key for checker serving certificates and the independent health client CA. Keep signing material outside Kubernetes application mounts and Git. Scope credentials to the issuer's RoleBinding. Dynamic names require individual Secret GETs within `astro-servers`. Keep unrelated Secrets out of that namespace. The issuer can create only approved UID-bound Secrets and readiness ConfigMaps through the webhook. It has no list or modification rights over Secrets. It validates the existing key, certificate chain, SAN, trust and expiry on retry. Stop for an ownership conflict, expiry or an orphaned marker. Rotate credentials through a separately reviewed maintenance procedure before expiry.
6. Use a distinct test slot and a fresh registration name for the following policy exercise. Keep the API worker off. It creates a retained fixture and marks it failed after dry-run scaling. Use a separate cluster for end-to-end acceptance. The impersonation mode below requires test-admin impersonation rights. For ordinary issuance omit `--impersonate-issuer`, supply the issuer kubeconfig and run with `--watch` under supervision.

```sh
sh scripts/k3s/verify-workload-access.sh "$TEST_CONTEXT" --provisioning
astroctl lab verify-provisioning-access --context "$TEST_CONTEXT" --cluster-uid "$TEST_UID" \
  --template "$profile/template.json" --slot "$TEST_SLOT" --server "$TEST_ID" --prepare-only
astroctl certificate issue --apply --context "$TEST_CONTEXT" --impersonate-issuer \
  --ca "$CHECKER_CA" --key "$CHECKER_KEY" --client-ca "$HEALTH_CLIENT_CA"
astroctl lab verify-provisioning-access --context "$TEST_CONTEXT" --cluster-uid "$TEST_UID" \
  --template "$profile/template.json" --slot "$TEST_SLOT" --server "$TEST_ID"
```

7. Before isolated integration, review the negative cases for wrong selectors, exposed Services, images, privilege, host access, Secret references, storage and stale scale. Set `ROUTER_DYNAMIC_ROUTES_ENABLED=true` for control and relay together and add the relay readiness probe `tcpSocket: {port: 8446}` in the enabled site patch. Mixed relays preserve static listeners after first installation while expired dynamic routes stop forwarding. Recheck the live Service and all current relay acknowledgements independently of TCP readiness. Only in the approved test environment, populate exactly one of the API's `direct_slots` or `playit_slots`, grant the test caller `servers:create` and explicit per-server permissions for lifecycle and checker tests, enable `reserve_endpoints` and `reconcile_servers`, and open `allow_new_registrations` last. Keep the agent stopped during internal verification. Record public traffic, game and storage evidence using the release gates above.

## Empty-world Playit relay rollout

Use the [optional patch](../deploy/k3s/overlays/single-node-playit-provisioning/empty-world-relay-rollout.json) during a maintenance window on a Playit v2 test site already running two ready relay replicas with dynamic routes enabled on control and relay. Default overlays remain unchanged. [Routing requirements](SPEC.md#empty-world-playit-relay-rollout) · [Cluster #5](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5#issuecomment-7887866770)

1. Pause new joins, provisioning and lifecycle changes. Check fresh authenticated player lists for **every** game using these relays, including static routes. Defer on any player, unavailable or stale result. Confirm capacity for a third relay while both existing Pods remain ready. Save the previous relay Deployment including image, strategy and grace period. Record both route revisions, origin EndpointSlice targets, relay and game Pod UIDs, and baseline UDP results.
2. Copy the patch into a separate site overlay beside its `kustomization.yaml`. Reference the enabled site as a resource so its replica count and readiness probe take effect before patching. The patch expects the relay as the first container, its first environment entry to be `ROUTER_DYNAMIC_ROUTES_ENABLED=true`, and TCP readiness on 8446. If the site orders fields differently, verify the paths and adjust indices in the site copy. Keep the guards.

   ```yaml
   resources: [../enabled-playit]
   patches:
     - path: empty-world-relay-rollout.json
       target: {kind: Deployment, name: astro-router-relay, namespace: astro-router}
   ```

3. Render with `kubectl kustomize` and require exactly one changed Deployment. Verify two replicas, `RollingUpdate`, `maxUnavailable: 0`, `maxSurge: 1`, three seconds of relay termination grace and an unchanged readiness probe. Server-side dry-run the relay Deployment against the verified test context. Recheck rosters and apply only that Deployment. Changing the grace period starts a rollout. Watch `kubectl --context "$TEST_CONTEXT" -n astro-router rollout status deployment/astro-router-relay` and probe both routes with fresh UDP source ports during and after replacement.
4. Keep joins closed until two replacement Pods are ready. For each origin, compare the ready, nonterminating EndpointSlice Pod UIDs with both replacement UIDs and with `route.relay_pod_uids` from authenticated control `GET /servers/{id}`. Require both routes `installed` at their original revisions, fresh acknowledgements, unchanged game Pods and correct world identity on each fresh UDP path. Record loss, gaps and any change of the UDP peer seen by the game.

If scheduling stalls, any identity or revision differs unexpectedly, or fresh traffic fails after convergence, keep maintenance active. Remove the patch from the site, restore the saved relay Deployment including strategy, image and grace period, and repeat the checks. A revision rollback alone may leave the Deployment strategy changed. Restoring `Recreate` can interrupt both routes.

In isolated trials the longest observed gap for an existing flow was 38.56 seconds with `Recreate` and 30.758 seconds with a rolling update and 30 seconds of grace. With three seconds of grace, one run measured 3.404 seconds and delivered 60 of 60 new flows. A repeat measured 3.604 and 9.610 seconds across the two worlds and delivered 61 of 62 new flows. Both routes returned to `installed` with unchanged game Pods. A replacement can change the UDP peer and interrupt a session. These observations provide no loss or interruption bound. [Active-session follow-up](https://github.com/astroneer-cluster/astro-router/issues/29)

## Direct relay verification

Use the [isolated verification procedure](provisioning-verification.md#mock-cluster) with the single-node Direct profile, `--profile direct-v1`, both test slot IDs, `--verify-checker`, `--verify-lifecycle` and a probe Pod carrying the trusted game ingress label. First confirm two successful starts, distinct bound claims and UDP world identities, followed by a stop and restart of each world on its original claim. The probe must lose the stopped world's replies while the other stays reachable. Confirm that the ingress probe cannot connect to either checker port or Pod RCON.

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

Replace only the relay Pod on the additional node. Wait for a new Pod UID there, then repeat those checks. Require a new snapshot and acknowledgement by the replacement and the surviving relay. Verify unchanged registration, game Pod, claim, route revision and startup operation identities. This exercise leaves the game node running throughout. Perform separate [storage and controller recovery](kubernetes-multinode.md) before enabling multi-node provisioning.

### Isolated Direct results on 2026-12-20

Both 58-resource profiles rendered and passed server-side dry-run against fresh K3s v1.35.5+k3s1. A separate attempt to replace existing single-node claim templates with `astro-worlds` was rejected as an immutable StatefulSet change. The multi-node storage profile remained inactive.

A control-plane fixture exercised the API and issuer ServiceAccounts on each slot. It approved the five resources at zero replicas, denied 14 mutations including an incorrect game Service port, authorized dry-run scale to zero and one, and refused scale after terminal failure. Reissuing checker credentials and reseeding reservations preserved the existing bindings. This fixture used a separate webhook container on the isolated Docker network with the admission identity and a test TLS URL because the first node could not start containerd. The subsequent end-to-end fixture used the deployed webhook Pod and Service.

The fresh single-node Direct fixture used K3d with K3s v1.35.5+k3s1, two API replicas, two relays, one controller, scoped certificate issuance, actual checker sidecars and simulated games. Local image index digest prefixes were `52a2ff6f` (API), `f0ddbd0b` (router), `46bfd0ae` (checker) and `cc3d624c` (mock game).

- Concurrent registration and replay after API replacement succeeded. Both operations reached `succeeded/start_server` with the documented endpoints and `external_join=unverified`. Public status and player reads returned 401 without a token, 403 to an unrelated viewer and 200 to the authorized operator. The ingress probe could not reach checker Services or Pods on TCP 8443/8444 or Pod TCP 1234.
- Each world stopped and restarted independently. During each stop the probe received no reply from that origin and the other world replied correctly. Each restart changed the Pod UID and preserved the original StatefulSet, registration, first-start operation, route revision and dedicated bound 5 GiB local-path claim. The mock world identity survived on both claims. The mock process used the full 120-second termination grace period.
- A second K3d node hosted one relay using the scheduling settings above. The controller reported two, then one, then two acknowledged relay UIDs during replacement. Both routes shared a fresh snapshot at each observation. The surviving UID was the only one present throughout. The probe verified both private Services at all three observations. Before and after replacement it also checked three payloads per listener on each relay Pod, including replies from the additional node. Both game Pod UIDs, claim UIDs, registrations and route revisions stayed unchanged.
- After review fixes, the fixture rolled out the new relay image first, then the controller and API (router `0d39544`, index `bab4849b` and API `47cb63e`, index `bac502b7`). Both existing registrations passed fresh two-node acknowledgements, UDP listener and Service probes, claim and operation identity checks, public checker reads and private access denials. This rerun used the existing claims and registrations.

Both K3d nodes shared one Docker host. These results cover internal UDP and relay replacement. They leave external Direct forwarding, launcher checks, PlayFab, Steam play, controller leadership, replicated storage, game node failure and backup restore unverified.
