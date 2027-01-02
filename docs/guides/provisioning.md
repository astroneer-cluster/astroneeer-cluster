# Create servers through the API

This guide sets up the profiles in which `astro-api` creates servers at runtime. They are off by default and not approved for production. For a normal installation, use the [Ubuntu installer](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md).

[Integrated sequence](../SPEC.md#provisioning-sequence) · [Slot encoding](../design/playit-endpoint-v2.md) · [Cluster infrastructure](https://github.com/astroneer-cluster/astroneeer-cluster/issues/7) · [Isolated acceptance](https://github.com/astroneer-cluster/astroneeer-cluster/issues/8)

## Choose a profile

| Overlay | Inventory and private ingress | Storage and rollout |
| --- | --- | --- |
| [Direct, single node](../../deploy/k3s/overlays/single-node-direct-provisioning/kustomization.yaml) | [Direct v1](../SPEC.md#direct-v1-workload-and-origin-binding), distinct IPv4 addresses on UDP 8777 | Retained `local-path` claims. Dynamic allocation and routing default off. |
| [Playit, single node](../../deploy/k3s/overlays/single-node-playit-provisioning/kustomization.yaml) | [Playit v2](../design/playit-endpoint-v2.md), one preallocated port across every hop | Retained `local-path` claims. Dynamic allocation, routing and agent default off. |
| [Direct, multi-node preview](../../deploy/k3s/overlays/multi-node-direct-provisioning/kustomization.yaml) | Same Direct v1 contract | **Render only.** Uses `astro-worlds` on both static workloads and the dynamic template. API, controller and relay replicas are zero. Admission blocks dynamic scale-up on this class. |

Use separate disposable environments. Never apply one storage profile over another. StatefulSet claim templates are immutable. A shared inventory name does not make a provider transition safe. Keep registration UIDs, revision encodings and occupied slots intact.

For Direct, configure an independent forwarding rule per public IPv4 address. The examples use documentation addresses. They install private Services and NetworkPolicy only. Use a trusted ingress Pod labeled `app.kubernetes.io/name=astro-game-ingress` in `astro-router` to forward to those Services. Verify the real ingress and return path separately. The shared immutable `playit-game-config-v3` ConfigMap supplies launcher settings and INI initialization for earlier workloads. Direct deploys no Playit agent.

| Example slot | Public IPv4 and UDP | Private relay Service in `astro-router` | Numeric relay target | Game Service → Pod UDP |
| --- | --- | --- | --- | --- |
| `slot-03` | `192.0.2.3:8777` | `slot-03-relay:8777` | 18779 | 8778 → 8777 |
| `slot-04` | `192.0.2.4:8777` | `slot-04-relay:8777` | 18780 | 8777 → 8777 |

For the multi-node preview, keep writers and dynamic routes disabled. Supply an independently verified replicated CSI class with a single-writer guarantee. Before any activation, require controller support for that class, leader takeover, verified previous-writer fencing, same-claim reattachment, stable route and off-cluster restore. `ReadWriteOnce` alone cannot prove writer exclusion. Leave ambiguous attachments pending and preserve the claim. Follow the [multi-node exercise](../design/kubernetes-multinode.md).

## Provider contracts

1. For Playit, the operator prewires a private Service, listener and one Playit tunnel per slot on the site's single agent. Confirm the tunnel UUID, agent ownership, public address, firewall, numeric origin address and identical UDP ports at every hop. Disable PROXY protocol. The writer has no provider credentials. Creating tunnels separately requires a supported provider interface and confirmed permissions.
2. Seed legacy bindings from the approved static registry. Keep the live inventory and per-slot state outside apply and pruning. Upgrade readers first. Freeze writers, compare inventories and retain every owner and binding on conditional update. A v1 registration revision includes the encoding version. Refuse automatic migration of v1 registration owners until an operator has verified a compatible revision transition. Record and review any such change offline. Re-read and confirm ownership after every ambiguous write.
3. The API leaves allocation off by default. With `reserve_endpoints` and a single approved list (`direct_slots` for v1 or `playit_slots` for Playit v2), find an existing UID and ID first. Otherwise bind just the first free allowlisted slot by ASCII ID. Exhaustion of a valid approved pool ends the operation with `no_ingress_slot` before resource creation. Recheck all inventory invariants, the owner and the registration UID after contention. `reconcile_servers` additionally requires `template_file` and router control. Close admission to new registrations with `allow_new_registrations=false` during recovery and preserve lookup.
4. API and validating admission share one immutable revision of `/etc/astro-provisioning/template.json`. It contains `revision` and an ordered `resources` array with a nonsecret ConfigMap, three Services and the zero-replica StatefulSet. Substitute `${SERVER_ID}`, `${UID}`, `${IPV4}`, `${PORT_TEXT}` in strings and replace the entire value `${PORT}` with the integer public and Pod port. In Direct templates `${GAME_SERVICE_PORT}` resolves separately to the integer game Service port. Use the current registration and verified slot as the only variable inputs. Require matching UID, selectors, digest-pinned images and commands, private Services, projected settings, exact mounts and retained local-path claim. Initialize the game's RCON password once on the volume. Preserve existing settings and saves on reboot.
5. A separate issuer validates the live registration and creates `{id}-checker-health-tls` with a certificate for `{id}-checker.astro-servers.svc` and a dedicated router client trust root. The issuer publishes `{id}-checker-ready` in `astro-servers` with ConfigMap data `registrationUid`, `secretName`, `dnsName` and `notAfter` (RFC 3339 UTC). Check this unexpired binding before marking resources prepared. Require a separate `checker-management-client-ca` trust root. Restrict Secret access to the issuer and approved mounts. Block adoption of unrelated objects.
6. A fail-closed validating webhook checks API creates against live UID, reservation and template. Check the parent StatefulSet and its identity on router scale requests. Keep zero or one replicas. Allow static scaling only for registered static IDs. Bind each role in the target namespace. Keep relay, game and Playit credentials separate. API and control lack Secret read, PVC mutation and RBAC writes.
7. Use `ROUTER_DYNAMIC_ROUTES_ENABLED` on both controller and relay. Map each approved slot to its private origin via `ROUTER_DYNAMIC_ORIGINS_FILE` entries with `slot_id`, `service` and numeric `port`. For Direct, include `direct_ipv4` matching the slot and upgrade relays before enabling Direct snapshots in control. Omit this field for Playit. Use dedicated relay client trust on TCP 8445 and verify peer IP, Pod name, UID and ServiceAccount. Provide the initial snapshot before relay readiness on TCP 8446. After atomic socket binding and swap, accept only current authenticated acknowledgements. Require every currently eligible Pod and at least one ready target. Invalidate acknowledgements on epoch, snapshot or membership changes and drop expired dynamic flows. [Router delivery](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md#relay-route-delivery)
8. Bootstrap `astro-router-slot-state-{slotId}` in `astro-router` with `data["state.json"]="{}"`. Give only control named get/update for this state. Persist the first start before scale with actor `astro-provisioner`, key `provision-start:<api-uuid>`, server, registration UID, slot, revision and operation IDs. Recover a lost response with the same key. Persist the returned `router-<uuid>` in `status.startupOperationId`. Bound startup by the original registration deadline of 15 minutes from the first persisted reservation worker observation. Compare an existing claim to the registration before scale. Record the bound claim UID at first mount and preserve it across Pod changes. Require fresh current-game readiness and renewed route confirmation before success. Keep external join unverified until a real Steam session is recorded.

The [first-start fixture](../../scripts/k3s/fixtures/first-start.json) extends the [synthetic preflight](../../scripts/k3s/fixtures/route-preflight.json) with two relay identities, partial/full/expired acknowledgements, one durable start and a Pod replacement on the same claim. Use it for tests only.

## Status

All dynamic writers are disabled in the shipped templates. Two registrations, contention for the last slot, recovery after lost responses and process replacement, admission denials and two Playit worlds passed in isolation. Still open are public Direct addresses, the external launcher check, runtime acceptance of the Rust templates ([#49](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49)) and recovery on several nodes ([#42](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42)). Production use waits for [#8](https://github.com/astroneer-cluster/astroneeer-cluster/issues/8).

Keep the static agent and occupied slots when you freeze dynamic operations. Follow [orphan recovery](../SPEC.md#recovery-and-acceptance) for the confirmed drain, the fencing of the previous writer, the backup and the separately authorized release of a slot.

## Game hook revisions

For fresh sites use [Rust revision 5](../SPEC.md#rust-game-provisioning-revisions). Both providers use the pinned game image to configure the assigned endpoint on the saved volume and run the game. The launcher handles SIGTERM. The webhook compares the entire rendered workload, including both image pins, against the registration’s revision.

The [game termination hook](../../deploy/k3s/README.md#graceful-game-termination) remains part of `playit-v2-4`, `direct-v1-single-4` and the inactive `direct-v1-multi-4` preview. For these bundles install the immutable hook ConfigMap in `astro-servers`. Keep its name suffix equal to the first 16 hexadecimal characters of the script’s SHA-256 over LF-normalized source. Changes require a new name, new template revisions and matching API configuration and admission bundles. The API creates five resources per registration.

Existing sites must retain the previous API and admission bundle while registrations reference it. Replacing that bundle in place can prevent preparation or scaling because the registration's template revision is immutable and admission compares the complete StatefulSet. There is no automatic migration. Plan a separately verified cutover with writers quiesced, saved and backed-up worlds, preserved claims and slot ownership, and a tested rollback. Never relabel a retained claim or rewrite a registration to force a revision match.

## Prepare an isolated profile

Select a single-node profile in a **fresh staged checkout** on a disposable cluster. Each contains the static example registrations `factory` and `second` and two dynamic listener examples. Keep running installations outside its apply and prune scope. The profile extends the [single-controller deployment](../../deploy/k3s/README.md#single-controller-lifecycle). It needs the CRD and state stores installed separately, Kubernetes validating admission policies and webhooks, working NetworkPolicy enforcement, local-path storage and credentials from separate test CAs. Supply `TEST_CONTEXT` and the independently verified disposable `kube-system` namespace UID as `TEST_UID`.

1. Freeze registration, reservation and scale writers. Render both base storage profiles and run the tests. Check that all site images can be pulled or imported by digest. The templates pin a locally imported checker image. Replace it with `ghcr.io/astroneer-cluster/astro-checker@sha256:7cc15aaa3ac55abbb5d7c5e28b334373b739736a95ce8e1dac33da9c0bf7febc` (v0.2.0) under a new template revision. Replace the other local names and digests with verified images too, including the init containers. Use an independent version of `template.json` and matching `template_revision` whenever a deployed template changes. Never recycle an accepted revision while registrations depend on it. Stage a mock game on test volumes during internal checks.
2. Prepare `INVENTORY` as a reviewed JSON file with no dynamic owners and all legacy assignments from `REGISTRY`. The [v1](../../scripts/k3s/fixtures/reservations.json) and [v2](../../scripts/k3s/fixtures/reservations-v2.json) fixtures each contain a synthetic owner for parser tests. In a fresh test-only copy remove just the registration owner on `slot-03`. Prepare fresh test slots, omitting their owners. Match `origins.json`, origin Services, numeric relay ports, per-slot state Role resource names and both ingress and egress policies to those approved slots. Verify actual private ClusterIPs against the agent dashboard before using tunnels. Preserve the site's static agent paths. The webhook exempts `factory` and `second` from dynamic scale validation only because this sample registry owns those static names. Before staging another site, match that list and the static Roles to its exact static registry.
3. Install the [registry](../../deploy/k3s/README.md#provisioning-registry-schema) and seed the static lifecycle records. Run the bootstrap first without `--apply`, review the comparison, then commit while writers are quiescent. It conditionally replaces a current ConfigMap and checks the result. Re-run from a fresh read after a conflict or lost response. It appends approved slots, preserves live bindings and refuses migration of a pool containing owned v1 registrations. Store inventory and slot state independently of the overlay.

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

7. Before isolated integration, review the negative cases for wrong selectors, exposed Services, images, privilege, host access, Secret references, storage and stale scale. Set `ROUTER_DYNAMIC_ROUTES_ENABLED=true` for control and relay together and add the relay readiness probe `tcpSocket: {port: 8446}` in the enabled site patch. Mixed relays preserve static listeners after first installation while expired dynamic routes stop forwarding. Recheck the live Service and all current relay acknowledgements independently of TCP readiness. Only in the approved test environment, populate exactly one of the API's `direct_slots` or `playit_slots`, grant the test caller `servers:create` and explicit per-server permissions for lifecycle and checker tests, enable `reserve_endpoints` and `reconcile_servers`, and open `allow_new_registrations` last. Keep the agent stopped during internal verification. Record public traffic, game and storage evidence in [Results](../verification/provisioning-verification.md#results).

## Empty-world Playit relay rollout

Use the [optional patch](../../deploy/k3s/overlays/single-node-playit-provisioning/empty-world-relay-rollout.json) during a maintenance window on a Playit v2 test site already running two ready relay replicas with dynamic routes enabled on control and relay. Default overlays remain unchanged. [Routing requirements](../SPEC.md#game-routing-and-storage) · [Cluster #5](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5#issuecomment-7887866770)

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

In isolated trials, an existing flow stopped for up to 38.6 seconds with `Recreate`, 30.8 seconds with a rolling update and 30 seconds of grace, and 3.4 to 9.6 seconds with three seconds of grace. Both routes returned to `installed` and the game Pods did not change. A replacement can change the UDP peer and interrupt a session, so do not treat these numbers as a limit. [Active sessions](https://github.com/astroneer-cluster/astro-router/issues/29)
