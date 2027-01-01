# Isolated Longhorn recovery trial

Run only on a dedicated Linux host with disposable K3s and QEMU VMs. The trial covers one protected relocation of `factory` from lab3 to lab4. Keep `second` on lab2. The host alone must control boot, disk access and cluster administration. The admission webhook applies to the entire dedicated cluster. Use no shared storage, other workloads or existing credentials. See the [storage contract](../../docs/SPEC.md#isolated-longhorn-and-qemu-authority).

## Host layout

Use a private directory (mode 0700), outside Git, on one Linux filesystem. Copy this directory's scripts there and use Python 3.11+, OpenSSL, and kubectl. Use a single TLS-verified K3s admin kubeconfig with embedded client credentials named `kubeconfig`. Set `KUBECONFIG` to its absolute path. The host address is 172.29.142.1. The three K3s servers lab2, lab3 and lab4 use 172.29.142.2 through .4, respectively, with embedded etcd, a certificate covering all three addresses and Longhorn 1.13.1 V1 installed. Use a dedicated disk for Longhorn on each VM. Start with namespace `astro-servers`, no namespace `astro-router`, no claims, PVs or VolumeAttachments, and three healthy, schedulable nodes. All servers must reach the host at TCP 9443 and 9444.

Use explicit QEMU UUIDs and a private QMP Unix socket, PID file and unique OS and replica disk per VM. Name lab3's files `vm3.uuid`, `vm3.sock`, `vm3.pid`, `node3.img` and `storage3.img`. Use no automatic restarts. On each VM install the built Linux amd64 Router with the `longhorn-qemu` profile, checker and API as `/opt/astro-lab/astro-router`, `astro-checker`, `astro-api`. Put the matching Linux runtime next to them, including `ld-linux-x86-64.so.2`, `libgcc_s.so.1`, `libc.so.6` and `libm.so.6`. Only the trusted administrator may write to it. Use private networking for the HTTPS API and UDP NodePorts.

## Exercise

Run the provider tests first. The fixture uses actual CSI storage and simulated game RCON/UDP peers. The optional Steam path requires a separate fresh trial, a temporary ingress forwarding the public UDP port 18777 to lab2:30777 and a public IPv4 in `public.ip`. Generate a disposable password with `openssl rand -hex 8 >tls/password` after preparation. Pass `--steam` to both games and services and to bootstrap, failure and recovered. Only factory runs the real game. Do not use live credentials or an existing world.

```sh
umask 077
export KUBECONFIG="$PWD/kubeconfig"
python3 -B test_fence.py -v
bash prepare.sh
python3 -B provision.py games
kubectl -n astro-servers wait --for=condition=Ready pods --all --timeout=300s
kubectl -n astro-servers get pods -o wide
kubectl -n longhorn-system get volumes.longhorn.io
```

Check that factory started on lab3 and second on lab2. Require three healthy RW replicas each. For the simulated games, verify two backups and fresh restores before installing admission. Wait for both temporary restore Pods to disappear and their volumes to detach. Keep the archive private.

```sh
export ASTRO_LAB_CLUSTER_UID="$(cat cluster.uid)"
mkdir -m 700 outside
for server in factory second; do
  python3 -B backup.py backup "$server" "$PWD/outside"
  python3 -B backup.py restore "$server" "$PWD/outside"
done
```

Enroll the original writers, run the authority in a separate terminal and install the webhook before exposing the protected controllers and relay. Confirm denied manual creation, two active worlds, one Lease holder and two API replicas. The protected API serves the checker over HTTPS. The internal control endpoint separately verifies the grant.

```sh
python3 -B server.py init fence.json fence
python3 -B server.py serve fence --bind 172.29.142.1 --cert tls/authority.crt --key tls/authority.key --ca tls/provider-client-ca.crt
```

```sh
python3 -B provision.py webhook
python3 -B exercise.py denied
python3 -B provision.py services
python3 -B exercise.py bootstrap
```

After confirming the original writer and exclusive attachments, the following command kills the registered lab3 VM, quarantines its disks and applies the out-of-service taint. For Steam require one connected player and a recent save after moving an item. Do not remove the gate, force attachment or reboot the old disks. Watch the Pod events, the original attachment disappearing, the generation-2 grant and the new attachment. Verify the same saved data and fresh checker response. Rejoin Steam at the same address and check the moved item.

```sh
python3 -B exercise.py failure
python3 -B exercise.py recovered
```

For the return test, retire the old node only after verifying both surviving replicas and the absence of old attachments. Keep both prior disks in quarantine. Rejoin a fresh lab3 VM with a new system UUID, node UID, boot and replica disks. Repeat `exercise.py recovered` with the same options. Record any HTTPS or UDP interruption, including on the fixed world. A single host does not establish independent physical failure domains.

For cleanup, stop the ingress, scale controllers and games to zero, verify detachment, then remove the webhook and stop the host authority. Remove the disposable claims and Longhorn installation, uninstall K3s in the guests and discard test disks and credentials. Keep only sanitized evidence.

## Control handover with simulated games

Run this sequence instead of the basic failure and recovery commands above, after bootstrap with both probe games and the webhook in place. Confirm that both worlds are ready before the fault and that the controller deployment has two running Pods on different nodes. Sample HTTPS and UDP separately throughout. Reuse one source port per world to avoid exhausting relay flow slots.

```sh
python3 -B test_continuity.py -v
python3 -B continuity.py pending
python3 -B continuity.py maintenance
python3 -B exercise.py failure --handover
python3 -B exercise.py recovered
python3 -B continuity.py complete
```

The first check temporarily redirects only the factory health port to hold a start operation and restores it after the leader change. The second holds the fixed world in maintenance during a new leadership term. The failure stage then quarantines the game VM, submits a start, replaces the leader while the old mount is absent and verifies the same pending operation before applying the out-of-service taint. The completion stage verifies the original operation and a single replacement writer. Record any outage on the witness world. An unavailable controller cannot renew a protected route.

The HTTPS NodePort uses local endpoints. Query lab2 while failing lab4 and confirm that lab2 has a ready API replica. For a trial that fails lab2, query lab4 instead. The UDP NodePorts must still reach the single relay on either node. Record timeouts separately for each protocol.

After the fresh-node return checks, stop the fixed world through the authenticated API and replace the leader once more. Verify the retained PVC, zero replicas and continued denial of UDP. This last step ends the fixed-world trial.

```sh
python3 -B continuity.py stop
```

## Restore a Steam world without a client

Use a fresh real-game trial with all three nodes ready. Follow the host setup and enrollment above with `--steam` on `provision.py games`, `provision.py services` and `exercise.py bootstrap`. Keep the gateway closed to players. Stop at bootstrap, before the VM failure step. Wait for a saved `SAVE_1` and zero connected players. Run the following commands from the private host directory containing the scripts, including `steam_archive.py`. The lab account must own this directory. Keep it outside Git.

```sh
umask 077
export KUBECONFIG="$PWD/kubeconfig"
export ASTRO_LAB_CLUSTER_UID="$(cat cluster.uid)"
python3 -B test_steam_restore.py -v
python3 -B steam_restore.py backup
```

The host takes two matching reads of `SaveGames` and `Config` and checks the authenticated original writer and save checkpoint. The archive `outside/steam-42.tar` contains private settings and credentials. Protect it and its receipts in the mode-0700 directory. Record the printed archive SHA-256 separately. A changing save or setting holds the backup. Retry after writes settle. The script never replaces a prior archive.

Withdraw any test forwarding. Scale down the original workloads without deleting their definitions, credentials or claims. Leave the authority running through detachment.

```sh
kubectl -n astro-router scale deployment astro-router-control astro-router-relay astro-api --replicas=0
kubectl -n astro-router wait --for=delete pods --all --timeout=180s
kubectl -n astro-servers scale statefulset factory second --replicas=0
kubectl -n astro-servers wait --for=delete pods --all --timeout=240s
kubectl get volumeattachments.storage.k8s.io
kubectl -n longhorn-system get volumes.longhorn.io
```

Proceed only when both namespaces have no Pods, no VolumeAttachment remains and both original Longhorn volumes show `detached`. Remove only this disposable lab's webhook with `kubectl delete validatingwebhookconfiguration lab-fence`. Stop the foreground authority with Ctrl+C. Keep `fence/` intact. A planned shutdown needs the original VM running. A separate trial with an intervening completed relocation needs the original disks still quarantined and all three nodes back in service.

```sh
python3 -B steam_restore.py restore
kubectl get volumeattachments.storage.k8s.io
kubectl -n longhorn-system get volumes.longhorn.io
```

The helper writes only the fresh retained claim `restore-steam-42`. It verifies paths, file digests, sizes, UID, GID, modes and modification times in whole seconds. The helper is removed using its Pod UID. Wait for the new claim to detach. If the copy fails, preserve the new claim for investigation. Do not reuse it.

Launching is an explicit step. The standalone Pod on lab4 first rechecks all restored files read-only, then uses the lab's real installer, game and checker. Its settings come from the archive. The original controllers and workloads must stay stopped.

```sh
python3 -B steam_restore.py launch
kubectl -n astro-servers wait --for=condition=Ready pod/restored-factory --timeout=600s
python3 -B steam_restore.py verify
```

If PlayFab registration or a fresh checker result is pending, wait and repeat only `verify`. It uses temporary loopback port forwards with mutual TLS. It checks the replacement Pod UID and startup time, loaded `SAVE_1`, original saved file and settings, and zero players. This test does not connect a Steam client.

The protected relay remains bound to the original PVC. The restored game has a separate lab NodePort at `172.29.142.2:31777/UDP`. A separately authorized external trial can retarget the temporary forwarding from `172.29.142.2:30777` to that new destination while retaining the IPv4 address from `public.ip` and public port `18777/UDP`. The script changes no gateway settings. Record external recovery separately. To finish, withdraw temporary forwarding and remove only the new Service and Pod. Wait for detachment before disposing of the lab.

```sh
kubectl -n astro-servers delete service restored-factory
kubectl -n astro-servers delete pod restored-factory --wait=true --timeout=240s
```
