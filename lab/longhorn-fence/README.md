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
