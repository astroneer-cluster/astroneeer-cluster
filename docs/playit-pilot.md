# Single-node Playit pilot

## Contract

This optional static pilot covers one preallocated IPv4 UDP tunnel and an isolated `factory` test world. Keep `second` private. [Game routing](SPEC.md#game-routing-and-storage) and [the static router registry](../deploy/k3s/base/management/registry.json) provide the existing service identities. This pilot does not change dynamic reservations, provision tunnels or migrate a running Compose project.

- The [offline installer](../scripts/k3s/README.md#initialize-the-installation-home) defaults to `--ingress direct`. Selecting `--ingress playit` requires `--public-ip`, `--public-port` and `--origin-ip`. Stage a site overlay in a fresh installation home. Preserve local edits on retry and reject conflicting site parameters. Never read an agent key or connect to a cluster during staging.
- An operator separately supplies the `playit-agent` Secret with a `secret-key` entry in `astro-router`. Only the agent mounts this key as a read-only file. Start the pinned daemon with the file path. Keep the key out of arguments, environment variables, deployment files and logs. Use one Recreate replica, its own ServiceAccount without a token or RBAC, and a dedicated network label. Expose no new public Service.
- Reserve `factory-relay` at the specified ClusterIP. Use one UDP port throughout the entire path without PROXY protocol. Only allow the agent to reach the factory relay listener on this port inside the application, plus cluster DNS and outbound provider communications. Keep management traffic and the second listener isolated.
- Set the static registry endpoint to the public IPv4 and UDP port. Set `listener_port`, `game_service_port`, both Service ports, both Pod ports and the permitted UDP route to that same port. Require an updated static router with configurable game Service ports. Reject collisions with the second UDP listener and existing public endpoint. For ports below 1024 verify the node permits unprivileged listeners without extra capabilities. Preserve the second game's UDP 8777 and both stopped StatefulSets with retained PVCs. On every Pod start, initialize only `PublicIP` and `[URL] Port` on the test PVC with the approved site values before launching the game. Configure the launcher with `OverwritePublicIP=false` and `CheckNetwork=false`. Preserve existing game state on restarts.
- Verify installer retry and rejection cases, direct and pilot renders, isolated server dry-run, mock replies from both worlds, and denied cross-world and management access. Require independent tunnel, external UDP, PlayFab registration, Steam join and reconnection evidence before considering a public rollout. A running agent alone cannot establish external reachability.

## Stage an isolated site

Use an empty test home. The example uses a documentation address, a sample Playit port and a free IP in the default K3s Service range. Replace all three with approved site values. The installer validates address syntax and RFC 1918 origin addressing. Check the actual Service CIDR and availability separately.

```sh
astroctl cluster install --home "$TEST_HOME" --ingress playit \
  --public-ip 192.0.2.55 --public-port 35769 --origin-ip 10.43.0.77
cd "$TEST_HOME/cluster"
site=deploy/k3s/overlays/site
kubectl kustomize "$site"
```

Use the generated `site` directory for all operations. Its parent overlay [single-node-playit](../deploy/k3s/overlays/single-node-playit/kustomization.yaml) supplies the agent and policies. The generated files add the reserved ClusterIP, game Pod port and public router registration. Repeat the same command to preserve edits. To change profiles or addresses, prepare a fresh home and review the differences. A deployed ClusterIP is immutable.

| Hop | Example UDP destination |
| --- | --- |
| Public Playit allocation and advertised game endpoint | `192.0.2.55:35769` |
| Playit local address inside K3s | `10.43.0.77:35769` on `factory-relay` |
| Relay Pod | `35769` |
| Game Service | `factory-game.astro-servers.svc:35769` |
| Game Pod named port `game` and `Engine.ini` | **`35769`** |

The game advertises its assigned port through [PlayFab](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/server-routing-and-lifecycle.md). Use the same UDP port for the Playit allocation, origin, relay and game.

## Validate before connecting a tunnel

Choose a disposable context with NetworkPolicy enforcement and private node, Pod and Service ranges. First review the [single-controller prerequisites](../deploy/k3s/README.md#single-controller-lifecycle), including certificate management, storage and authentication. Build or import the approved service images. Use the [updated router](https://github.com/astroneer-cluster/astro-router/pull/19) for both control and relay so both read the optional static `game_service_port`. Review the rendered registry shared by control and relay. Use only a test HTTPS hostname and ingress.

```sh
kubectl --context "$TEST_CONTEXT" apply -f deploy/k3s/base/namespaces.yaml
kubectl --context "$TEST_CONTEXT" apply --dry-run=server -k "$site"
```

For mock testing, use a separate copy of the rendered resources. Apply just the namespace policies, relay ServiceAccount, registry ConfigMap, relay Deployment and private Services. Keep the agent, real games and public ingress absent. Run labeled mock games on the named UDP ports from the rendered Pod templates. Each echoes its server ID, a colon and the payload. Run two Node.js 24 test Pods with astroctl 0.2+ installed in `astro-router`, one labeled `app.kubernetes.io/name=astro-game-ingress` and one labeled `app.kubernetes.io/name=playit-agent`, without credentials. Wait for relay and Service convergence. Check both routes before testing the restricted path.

```sh
kubectl --context "$TEST_CONTEXT" -n astro-servers get endpointslices
kubectl --context "$TEST_CONTEXT" -n astro-router exec -i udp-test -- \
  astroctl lab verify-relay --factory-port 35769
kubectl --context "$TEST_CONTEXT" -n astro-router exec -i playit-test -- \
  astroctl lab verify-relay --factory-port 35769 --playit
```

Require both IDs from the first probe, and a factory reply and second timeout from the Playit probe. Confirm the Playit source also cannot reach either game directly or connect to control TCP 8443 or checker management TCP 8444. Verify the same TCP targets are reachable from an authorized API-labeled test Pod. Remove mock Pods and their selectors before running real games.

## Activate only in an approved test cluster

1. Verify a dedicated agent identity with one preallocated UDP tunnel and a fresh key. Revoke compromised keys and stop any other agent using this identity. Keep the tunnel disconnected until local checks pass. The [agent policy](../deploy/k3s/overlays/single-node-playit/network.yaml) allows cluster DNS and the factory listener. It also permits outbound UDP and TCP 443 to non-excluded IPv4 ranges. Restrict internet access to confirmed provider destinations at the site firewall. Verify provider connectivity and the actual CNI rules.
2. Follow the [Secret setup guide](../scripts/k3s/playit-secret.md) to supply the agent key using the hidden prompt or a protected file outside the installation and Git. The bootstrap preserves an existing Secret. Use an explicit rotation procedure for key changes and restart the Deployment. The pinned [daemon](https://github.com/playit-cloud/playit-agent/blob/v2.1.1/packages/playitd/src/daemon.rs) accepts a raw hexadecimal key file. The [image entrypoint](https://github.com/playit-cloud/playit-agent/blob/v2.1.1/docker/entrypoint.sh) would put the value in the process arguments, so the Deployment invokes the daemon directly.

   ```sh
   astroctl playit setup --apply --context "$TEST_CONTEXT"
   ```

3. Prepare a dedicated test claim for `saved-factory-0` with a writable `world/Config/WindowsServer` directory. The installer sets `PUBLIC_IP` and `SERVER_PORT` on the second init container. Kubernetes expands these values into the updater arguments before startup. The updater sets `PublicIP` in `AstroServerSettings.ini` to the allocated public IPv4 and `[URL] Port=35769` in `Engine.ini` for the example. Existing INI files retain their permission modes. Confirm that the game and checker can read them and the updater can replace them with group 1000 before mounting an existing test world. Verify private join and RCON settings. The game copies a writable `/astrotux/launcher.toml` with `OverwritePublicIP=false` and `CheckNetwork=false` on every boot. Keep both StatefulSets stopped until storage and certificates are ready.
4. After the server dry-run and site approval, apply the reviewed site once with `kubectl --context "$TEST_CONTEXT" apply -k "$site"`. Verify one agent, the reserved origin and the listener. Set the tunnel's local address to the reserved ClusterIP and the allocated UDP port (35769 here), with PROXY protocol off. Verify external UDP with a temporary echo backend first. Remove it before starting the real test world through authenticated lifecycle control. Check the actual game binding, matching EndpointSlice, fresh checker status, exact PlayFab tuple and entry from an external Steam client. Reconnect after replacing the agent and restarting the world. Record results separately.
5. To roll back, disable the tunnel, scale `deployment/playit-agent` to zero in `astro-router`, and verify the agent is disconnected. Save and stop the test world using lifecycle control. Retain the claim and addresses until recovery and traffic drain are confirmed. Review and remove pilot-only resources separately. Applying a direct overlay alone leaves the old agent and its policies behind.

## Move one static tunnel to a fresh world

Schedule a short outage. Keep the existing Playit agent, tunnel, firewall, public endpoint and origin Service ClusterIP. The same UDP port must reach the new game through the relay. Only one workload may use the server GUID and public binding at a time.

1. Save the current static registry, API configuration, named RBAC grants and deployment references for rollback. Stage a new DNS-label server ID at zero replicas with its own empty `Retain` PVC, headless Service, private game and checker Services and fresh lifecycle state. Issue the checker certificate for `<id>-checker.astro-servers.svc`. Prepare the API registration and caller grants, scope router permissions to the required resources and dry-run the manifests.
2. Check connected players and pending operations. Quiesce joins and lifecycle changes, save the active world and verify the save on disk. Stop the old server through the authenticated API. Confirm graceful game shutdown, zero replicas and Pod removal. Back up and verify the old saved directory and retain its claim.
3. Copy only the private game settings to the new volume, preserving the owner, player permissions, join password and player limit. Set `ServerName` and `ActiveSaveFileDescriptiveName` to the requested display and save names. Start with empty save and backup directories. Keep checker operation history separate.
4. Switch the static route from the old ID to the new one. Roll out control and relay with the same registry and the API with its matching configuration. Verify the new Service selectors and port mappings. Start through the authenticated API. Check fresh UDP and RCON readiness, the display name, the active save and PlayFab registration at the original endpoint. If the game chooses a default save name, use [a named save](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/rcon-reference.md) and verify the active name and file before admitting players.
5. Reopen joins and connect from the existing Steam favorite with the original password. Record a visible gameplay change, save, stop and restart. Rejoin and verify that change and the settings on the same PVC. Check the firewall separately from an allowed and a denied network.

To revert, quiesce joins, save and stop the replacement, and verify its Pod is gone. Restore the previous registry, API configuration, grants and deployment references. Start the old workload on its retained claim and verify the original world through Steam. Preserve the replacement claim for recovery.

## Single-world pilot evidence

On 2026-12-20, a single-node K3s pilot passed a public UDP echo test, then registered the game with PlayFab and accepted a Steam client. The client captured bidirectional UDP. The game logged a join at 10:05:31 and departure at 10:06:31 KST. A later home-network join succeeded after applying a source allowlist. The operator confirmed the Playit firewall validation.

After the cutover, the replacement server saved a fresh world under the requested name and reloaded it from the same PVC after restart. The save file hash matched across the restart. The player used the existing Steam favorite and Playit tunnel to join the replacement world at 10:38:57 KST.

Later that day, the static production server `new-world` stopped and restarted through the management API. The replacement Pod reused the original `local-path` PVC `saved-new-world-0` and PV `astroneer-new-world-local` on the same node. The SHA-256 hash of the active `new_world` save matched the hash recorded while the server was stopped.

The launcher logged a fresh PlayFab registration at 16:03:05 KST. The game logged a join at 16:07:05 and departure at 16:10:23 KST. The operator confirmed reconnecting through Steam at the existing endpoint and playing during the session. The server remained ready after departure. [Live verification record](https://github.com/astroneer-cluster/astroneeer-cluster/issues/4#issuecomment-7882415744)

The broader two-world checks remain open. [#4](https://github.com/astroneer-cluster/astroneeer-cluster/issues/4) covers restoring gameplay progress and settings across Pod replacement while verifying that the other world's claim and data stay independent. [#5](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5) covers concurrent PlayFab registrations and Steam joins, retries against a stopped or unregistered server, and the launcher UDP self-check before readiness. The single-world pilot used `CheckNetwork=false`.

## Latency

Playit adds a round trip between the host and its tunnel server. One home connection in Korea measured a 37 ms median and 250 ms peak in a 15-minute trial. Compare Direct under the same player load if the site can expose the approved UDP endpoint. Measure gateway and external latency together to distinguish local congestion from delays further along the route.
