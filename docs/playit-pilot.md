# Single-node Playit pilot

## Contract

This optional static pilot covers one preallocated IPv4 UDP tunnel and an isolated `factory` test world. Keep `second` private. [Game routing](SPEC.md#game-routing-and-storage) and [the static router registry](../deploy/k3s/base/management/registry.json) provide the existing service identities. This pilot does not change dynamic reservations, provision tunnels or migrate a running Compose project.

- The [offline installer](../scripts/k3s/README.md#initialize-the-installation-home) defaults to `--ingress direct`. Selecting `--ingress playit` requires `--public-ip`, `--public-port` and `--origin-ip`. Stage a site overlay in a fresh installation home. Preserve local edits on retry and reject conflicting site parameters. Never read an agent key or connect to a cluster during staging.
- An operator separately supplies the `playit-agent` Secret with a `secret-key` entry in `astro-router`. Only the agent mounts this key as a read-only file. Start the pinned daemon with the file path. Keep the key out of arguments, environment variables, deployment files and logs. Use one Recreate replica, its own ServiceAccount without a token or RBAC, and a dedicated network label. Expose no new public Service.
- Reserve `factory-relay` at the specified ClusterIP. Map the single tunnel to this IP on UDP 8777 without PROXY protocol. Only allow the agent to reach the factory relay listener on UDP 18777 inside the application, plus cluster DNS and outbound provider communications. Keep management traffic and the second listener isolated.
- Set the static registry endpoint to the public IPv4 and UDP port. Keep `factory-game` on Service UDP 8777 and map its named target and network policy to the factory Pod's public port. Preserve the second game's UDP 8777 and both stopped StatefulSets with retained PVCs. Before starting, prepare a test PVC with matching `PublicIP` and `[URL] Port`. Configure the launcher with `OverwritePublicIP=false` and `CheckNetwork=false`. Preserve existing game state on restarts.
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
| Playit local address inside K3s | `10.43.0.77:8777` on `factory-relay` |
| Relay Pod | `18777` |
| Game Service | `factory-game.astro-servers.svc:8777` |
| Game Pod named port `game` and `Engine.ini` | **`35769`** |

The private Services translate ports. Setting the game's port to the private Service port would cause [PlayFab lookup](server-routing-and-lifecycle.md) to use the wrong public address.

## Validate before connecting a tunnel

Choose a disposable context with NetworkPolicy enforcement and private node, Pod and Service ranges. First review the [single-controller prerequisites](../deploy/k3s/README.md#single-controller-lifecycle), including certificate management, storage and authentication. Build or import the approved service images. Confirm the router supports relay mode. Review the rendered registry shared by control and relay. Use only a test HTTPS hostname and ingress.

```sh
kubectl --context "$TEST_CONTEXT" apply -f deploy/k3s/base/namespaces.yaml
kubectl --context "$TEST_CONTEXT" apply --dry-run=server -k "$site"
```

For mock testing, use a separate copy of the rendered resources. Apply just the namespace policies, relay ServiceAccount, registry ConfigMap, relay Deployment and private Services. Keep the agent, real games and public ingress absent. Run labeled mock games on the named UDP ports from the rendered Pod templates. Each echoes its server ID, a colon and the payload. Run two Python test Pods in `astro-router`, one labeled `app.kubernetes.io/name=astro-game-ingress` and one labeled `app.kubernetes.io/name=playit-agent`, without credentials. Wait for relay and Service convergence. Check both routes before testing the restricted path.

```sh
kubectl --context "$TEST_CONTEXT" -n astro-servers get endpointslices
kubectl --context "$TEST_CONTEXT" -n astro-router exec -i udp-test -- \
  python - < scripts/k3s/verify-relay.py
kubectl --context "$TEST_CONTEXT" -n astro-router exec -i playit-test -- \
  python - --playit < scripts/k3s/verify-relay.py
```

Require both IDs from the first probe, and a factory reply and second timeout from the Playit probe. Confirm the Playit source also cannot reach either game directly or connect to control TCP 8443 or checker management TCP 8444. Verify the same TCP targets are reachable from an authorized API-labeled test Pod. Remove mock Pods and their selectors before running real games.

## Activate only in an approved test cluster

1. Verify a dedicated agent identity with one preallocated UDP tunnel and a fresh key. Revoke compromised keys and stop any other agent using this identity. Keep the tunnel disconnected until local checks pass. The [agent policy](../deploy/k3s/overlays/single-node-playit/network.yaml) allows cluster DNS and the factory listener. It also permits outbound UDP and TCP 443 to non-excluded IPv4 ranges. Restrict internet access to confirmed provider destinations at the site firewall. Verify provider connectivity and the actual CNI rules.
2. Supply a protected file containing only the fresh agent key. Create the Secret once, with shell tracing disabled. The file must be outside the installation and Git. Skip creation if already supplied. Use an explicit rotation procedure for key changes and restart the Deployment. The pinned [daemon](https://github.com/playit-cloud/playit-agent/blob/v2.1.1/packages/playitd/src/daemon.rs) accepts a raw hexadecimal key file. The [image entrypoint](https://github.com/playit-cloud/playit-agent/blob/v2.1.1/docker/entrypoint.sh) would put the value in the process arguments, so the Deployment invokes the daemon directly.

   ```sh
   kubectl --context "$TEST_CONTEXT" -n astro-router create secret generic playit-agent \
     --from-file=secret-key="$PROTECTED_KEY_FILE"
   ```

3. Prepare a dedicated test claim for `saved-factory-0` with a writable `world/Config/WindowsServer` directory. While stopped, set `PublicIP` in `AstroServerSettings.ini` to the allocated public IPv4 and `[URL] Port=35769` in `Engine.ini` for the example allocation. Preserve private join and RCON settings. The installer stages manifests only. Supply a site-specific writable `/astrotux/launcher.toml` in the game image or bootstrap and verify `[launcher]` settings `OverwritePublicIP=false` and `CheckNetwork=false` on every boot. Keep both StatefulSets stopped until storage, launcher and certificates are ready.
4. After the server dry-run and site approval, apply the reviewed site once with `kubectl --context "$TEST_CONTEXT" apply -k "$site"`. Verify one agent, the reserved origin and the listener. Set the tunnel's local address to the reserved ClusterIP and UDP 8777, with PROXY protocol off. Verify external UDP with a temporary echo backend first. Remove it before starting the real test world through authenticated lifecycle control. Check the actual game binding, matching EndpointSlice, fresh checker status, exact PlayFab tuple and entry from an external Steam client. Reconnect after replacing the agent and restarting the world. Record results separately.
5. To roll back, disable the tunnel, scale `deployment/playit-agent` to zero in `astro-router`, and verify the agent is disconnected. Save and stop the test world using lifecycle control. Retain the claim and addresses until recovery and traffic drain are confirmed. Review and remove pilot-only resources separately. Applying a direct overlay alone leaves the old agent and its policies behind.

## Verification boundary

On disposable K3s v1.35.5+k3s1 the example produced 41 resources accepted by server dry-run. With an integrated test relay image and synthetic games, EndpointSlices reported factory UDP 35769 and second UDP 8777. Four concurrent clients reached both worlds via private Services. Two independently created Playit-labeled test Pods reached factory only. Direct game traffic and both management TCP checks from the Playit source were denied. The agent ServiceAccount could not read Secrets. These checks used no agent credential. Agent connectivity, external UDP, real game startup, PlayFab and Steam remain separate acceptance tests.
