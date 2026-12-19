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
python3 scripts/k3s/install.py --home "$TEST_HOME" --ingress playit \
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

The game advertises its assigned port through [PlayFab](server-routing-and-lifecycle.md). Use the same UDP port for the Playit allocation, origin, relay and game.

## Validate before connecting a tunnel

Choose a disposable context with NetworkPolicy enforcement and private node, Pod and Service ranges. First review the [single-controller prerequisites](../deploy/k3s/README.md#single-controller-lifecycle), including certificate management, storage and authentication. Build or import the approved service images. Use the [updated router](https://github.com/astroneer-cluster/astro-router/pull/19) for both control and relay so both read the optional static `game_service_port`. Review the rendered registry shared by control and relay. Use only a test HTTPS hostname and ingress.

```sh
kubectl --context "$TEST_CONTEXT" apply -f deploy/k3s/base/namespaces.yaml
kubectl --context "$TEST_CONTEXT" apply --dry-run=server -k "$site"
```

For mock testing, use a separate copy of the rendered resources. Apply just the namespace policies, relay ServiceAccount, registry ConfigMap, relay Deployment and private Services. Keep the agent, real games and public ingress absent. Run labeled mock games on the named UDP ports from the rendered Pod templates. Each echoes its server ID, a colon and the payload. Run two Python test Pods in `astro-router`, one labeled `app.kubernetes.io/name=astro-game-ingress` and one labeled `app.kubernetes.io/name=playit-agent`, without credentials. Wait for relay and Service convergence. Check both routes before testing the restricted path.

```sh
kubectl --context "$TEST_CONTEXT" -n astro-servers get endpointslices
kubectl --context "$TEST_CONTEXT" -n astro-router exec -i udp-test -- \
  python - --factory-port 35769 < scripts/k3s/verify-relay.py
kubectl --context "$TEST_CONTEXT" -n astro-router exec -i playit-test -- \
  python - --factory-port 35769 --playit < scripts/k3s/verify-relay.py
```

Require both IDs from the first probe, and a factory reply and second timeout from the Playit probe. Confirm the Playit source also cannot reach either game directly or connect to control TCP 8443 or checker management TCP 8444. Verify the same TCP targets are reachable from an authorized API-labeled test Pod. Remove mock Pods and their selectors before running real games.

## Activate only in an approved test cluster

1. Verify a dedicated agent identity with one preallocated UDP tunnel and a fresh key. Revoke compromised keys and stop any other agent using this identity. Keep the tunnel disconnected until local checks pass. The [agent policy](../deploy/k3s/overlays/single-node-playit/network.yaml) allows cluster DNS and the factory listener. It also permits outbound UDP and TCP 443 to non-excluded IPv4 ranges. Restrict internet access to confirmed provider destinations at the site firewall. Verify provider connectivity and the actual CNI rules.
2. Follow the [Secret setup guide](../scripts/k3s/playit-secret.md) to supply the agent key using the hidden prompt or a protected file outside the installation and Git. The bootstrap preserves an existing Secret. Use an explicit rotation procedure for key changes and restart the Deployment. The pinned [daemon](https://github.com/playit-cloud/playit-agent/blob/v2.1.1/packages/playitd/src/daemon.rs) accepts a raw hexadecimal key file. The [image entrypoint](https://github.com/playit-cloud/playit-agent/blob/v2.1.1/docker/entrypoint.sh) would put the value in the process arguments, so the Deployment invokes the daemon directly.

   ```sh
   python3 scripts/k3s/configure-playit-secret.py --context "$TEST_CONTEXT"
   ```

3. Prepare a dedicated test claim for `saved-factory-0` with a writable `world/Config/WindowsServer` directory. The installer sets `PUBLIC_IP` and `SERVER_PORT` on the second init container. Kubernetes expands these values into the updater arguments before startup. The updater sets `PublicIP` in `AstroServerSettings.ini` to the allocated public IPv4 and `[URL] Port=35769` in `Engine.ini` for the example. Existing INI files retain their permission modes. Confirm that the game and checker can read them and the updater can replace them with group 1000 before mounting an existing test world. Verify private join and RCON settings. The game copies a writable `/astrotux/launcher.toml` with `OverwritePublicIP=false` and `CheckNetwork=false` on every boot. Keep both StatefulSets stopped until storage and certificates are ready.
4. After the server dry-run and site approval, apply the reviewed site once with `kubectl --context "$TEST_CONTEXT" apply -k "$site"`. Verify one agent, the reserved origin and the listener. Set the tunnel's local address to the reserved ClusterIP and the allocated UDP port (35769 here), with PROXY protocol off. Verify external UDP with a temporary echo backend first. Remove it before starting the real test world through authenticated lifecycle control. Check the actual game binding, matching EndpointSlice, fresh checker status, exact PlayFab tuple and entry from an external Steam client. Reconnect after replacing the agent and restarting the world. Record results separately.
5. To roll back, disable the tunnel, scale `deployment/playit-agent` to zero in `astro-router`, and verify the agent is disconnected. Save and stop the test world using lifecycle control. Retain the claim and addresses until recovery and traffic drain are confirmed. Review and remove pilot-only resources separately. Applying a direct overlay alone leaves the old agent and its policies behind.
