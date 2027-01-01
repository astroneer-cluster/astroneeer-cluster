# Nodes and storage

English · [한국어](../ko/cluster.md) · [日本語](../ja/cluster.md)

Read this page when you want to run servers on more than one computer or keep the worlds somewhere other than the first computer. You can also share game files on one computer. A [coding assistant](assistant.md) can do these steps for you. Each task starts with the information it needs.

[What is possible](#what-is-possible) · [Choose a storage](#choose-a-storage) · [Share game files](#share-game-files) · [Add a node](#add-a-node) · [Install Longhorn](#install-longhorn) · [Install OpenEBS](#install-openebs) · [Put a new server on another node or storage](#put-a-new-server-on-another-node-or-storage) · [Move a world](#move-a-world) · [Remove a node](#remove-a-node) · [Remove a storage](#remove-a-storage)

> `STORAGE_CLASS`, `SERVER_1_NODE` and `--with-settings` need astroctl 0.11.0 or later.

The commands use the context of an installation on Ubuntu without WSL:

```sh
export KUBECONFIG=~/.kube/config ctx=astroneer
```

If each command starts in a new shell, as with a coding assistant, set both again each time.

## What is possible

- A **node** is a computer that belongs to the K3s cluster. The first node is the computer where you ran the installer. It controls the cluster. When it is off, nobody can manage or join the servers.
- More nodes give you room for more games. They do not protect you from a failure. When a node fails, its servers do **not** start on another node.
- For a multi-node cluster, each node needs its own Ubuntu 24.04 on x86_64 without WSL, and all nodes have to be in the same private network. With WSL only a [second distribution on the same PC](install.md#wsl) is possible, and the installer adds it.
- K3s v1.35.5, Longhorn 1.13.1 and OpenEBS 4.6.2 were tested on 2026-12-26 with two virtual machines with Ubuntu 24.04. The test added and removed a node, created worlds on every storage, backed them up, restored and moved them. Not tested: playing on a second node, three or more nodes, the failure of a node, real PCs.

The astroctl 0.18.0 installer accepts ARM64 for a single Ubuntu 24.04 node without WSL. The [ARM64 test](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/verification/arm64-orbstack.md) used one Ubuntu 24.04 node and a separate `local-path` volume for each static world. ARM64 WSL, multi-node ARM64 clusters, mixed x86_64 and ARM64 clusters and [worlds created through the API](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49) are outside that test. Use the node and storage procedures below on x86_64.

## Choose a storage

With the astroctl 0.13.0 installer, each server keeps its world and settings in `Astro/Saved` on its own persistent volume claim (PVC). Choosing Longhorn for the world replicates this data. It does not cache the game files downloaded from Steam.

By default the game files live in the game container. If K3s restarts that container, it downloads the files again even within the same Pod. Stopping a server with `astroctl stop` removes its Pod. On the next start the new Pod downloads the game files and opens the same world, even on the same node.

| Storage | `STORAGE_CLASS` | Where a world is | Choose it when |
| --- | --- | --- | --- |
| Local folder | `local-path` | In `~/.astroneer/storage` of one node. The game runs only there. | You have one computer or want it simple. This is the default. |
| Longhorn | `longhorn` | Copies on several nodes. The game can run on any of them. | You have two or more nodes and want to move servers between them. It needs more memory, CPU and network. With one computer it has no advantage and was not tested. |
| OpenEBS Local PV Hostpath | `openebs-hostpath` | In `/var/openebs/local` of one node. The game runs only there. | You already use OpenEBS. Compared with the local folder it has no advantage for the games. |
| Another one | A name from `kubectl get storageclass` | Depends on the storage | You already use it. It has to support `ReadWriteOnce` volumes with a file system. Not tested. |

- The storage applies only to new worlds. For an existing one see [Move a world](#move-a-world).
- Copies are no backup. A world that is deleted or damaged is deleted or damaged in every copy. Keep making [backups](operate.md#back-up-and-restore-a-world).

## Share game files

From astroctl 0.13.0 you can switch existing static servers one at a time. One Job downloads a Steam build to a separate PVC. Each node copies the build to its SSD once and the game reads it there. Each server keeps its existing world PVC. Updating the CLI or running `astroctl init` leaves the current deployment in place.

Only existing servers using the [v0.1.0 game image](https://github.com/astroneer-cluster/astro-game-server/releases/tag/v0.1.0) at `sha256:6b148b5ba838d0c57c3ab7271c7a13bf2c32765582de23b67582b4abec56ed1e` can use the shared-build helper. The game and the installer Job must use the same image. Keep it even if `astroctl updates` reports v0.1.1. New servers on v0.1.1 cannot use this procedure.

The operator runs the helper and the rollback commands. A coding assistant can inspect the current setup and explain the procedure in read-only mode.

**1. Check the installation.** [Update the CLI](astroctl.md#install-only-the-cli) on the first node. Use Bash, `jq`, `sha256sum`, `kubectl` and game image v0.1.0. Use the context above (`astro-wsl` in WSL). Confirm that the CLI and Kubernetes point to the same site. Replace `factory` with the server ID. API-created servers are excluded.

```sh
astroctl --version
astroctl list
kubectl --context "$ctx" -n astro-servers get statefulsets,pvc
cd "$(npm root -g)/@mirolab/astroctl/bundle"
claim=deploy/k3s/overlays/shared-builds/claim.yaml
```

On every node that can run the game, prepare an empty, dedicated SSD directory `/var/lib/astroneer/build-cache` (owner `1000:1000`, mode `0755`). Allow this `hostPath` and reserve space for each retained build and a temporary copy. Only trusted preparation jobs should write here.

**2. Create the build PVC once.** Choose one of the following commands. Check the requested 20 GiB and the storage class first. If `astro-game-builds` already exists, verify its purpose and settings before reusing it.

**Several nodes** require [Longhorn](#install-longhorn) with `ReadWriteMany` and an NFS client (`nfs-common` on Ubuntu) on each node.

```sh
kubectl --context "$ctx" create -f "$claim"
```

**One node only** can use `local-path` with `ReadWriteOnce`. The installer Job and all games sharing the build must run on that node. This variant has not been tested on a live cluster.

```sh
kubectl patch --local -f "$claim" --type=merge \
  -p '{"spec":{"storageClassName":"local-path","accessModes":["ReadWriteOnce"]}}' -o yaml |
  kubectl --context "$ctx" create -f -
```

**3. Install one build.** Verify the game version and the Steam manifest ID for Windows depot `728471`. These values are an example. Start with the preview and review it before using `--apply`.

```sh
version=1.47.12.0
manifest=7449191566742934384
bash scripts/k3s/shared-builds.sh --context "$ctx" install "$version" "$manifest"
bash scripts/k3s/shared-builds.sh --context "$ctx" install "$version" "$manifest" --apply
kubectl --context "$ctx" -n astro-servers wait --for=condition=complete --timeout=1h "job/install-build-$manifest"
```

Keep the completed Job and its ConfigMap. The helper checks both when selecting the build. If the Job fails, inspect its logs and leave the servers on their current builds.

**4. Switch one server.** Pause other management requests. Run one command at a time. Check that everyone has left, save and stop the server, then [back up the world](operate.md#back-up-and-restore-a-world). Keep a private copy of the current Pod template (`$template`) for the first rollback. If already stopped, start with the backup.

```sh
astroctl players factory
astroctl save factory --wait
astroctl stop factory --wait
astroctl backup factory --context "$ctx" --no-save
template=$(mktemp "$HOME/factory-before-switch.XXXXXXXX")
kubectl --context "$ctx" -n astro-servers get statefulset factory -o json |
  jq -e '{uid:.metadata.uid, template:.spec.template}' > "$template"
echo "$template"
bash scripts/k3s/shared-builds.sh --context "$ctx" select "$version" "$manifest" factory
```

Continue only after the backup and preview succeed. Check the server ID and mount paths. If the Pod still exists or another Pod is using the world PVC, wait until it has finished.

```sh
bash scripts/k3s/shared-builds.sh --context "$ctx" select "$version" "$manifest" factory --apply
astroctl start factory --wait --timeout 1500
kubectl --context "$ctx" -n astro-servers logs factory-0 -c prepare-build
astroctl status factory
```

Check the selected version and the loaded world before repeating step 4 for the next server. Each new Pod needs the source PVC mounted, even when it finds a verified local copy.

**Rollback.** Stop the server and pause other management requests. To go back to a previous shared build, repeat the selection with its version and manifest. To undo the first switch, set `template` to the private file saved before sharing on this server. Review it for later changes you need to keep. Run this block in Bash only after the Pod and all other users of its world PVC are gone.

```sh
(
  set -euo pipefail
  k=(kubectl --context "$ctx" -n astro-servers)
  patch=$("${k[@]}" get statefulset factory -o json |
    jq -ec --slurpfile old "$template" '
      select(.metadata.uid == $old[0].uid and .metadata.deletionTimestamp == null
        and .spec.replicas == 0 and (.status.replicas // 0) == 0
        and any(.spec.template.spec.initContainers[]; .name == "prepare-build")
        and all($old[0].template.spec.initContainers[]; .name != "prepare-build")) |
      [{op:"test",path:"/metadata/resourceVersion",value:.metadata.resourceVersion},
       {op:"test",path:"/spec/replicas",value:0},
       {op:"replace",path:"/spec/template",value:$old[0].template}]')
  "${k[@]}" get pods -o json | jq -e '
    .items | all(.metadata.name != "factory-0" and
      all(.spec.volumes[]?; .persistentVolumeClaim.claimName != "saved-factory-0"))' >/dev/null
  "${k[@]}" patch statefulset factory --type=json --patch-file /dev/stdin <<< "$patch"
)
```

If the checks fail, stop and verify the server, template and PVC users. Restore a compatible world backup if necessary before starting the server. Keep all builds in use.

Before rerunning the installer to update or add a server, restore the original Pod template of each stopped server using shared files. Otherwise the installer may merge the two configurations. Run the installer with `--no-start`, save the new templates and reselect the builds before starting the servers.

[Two-node verification](https://github.com/astroneer-cluster/astroneeer-cluster/issues/144) confirmed one Steam download, no repeat download after Pod replacement, separate saves and rollback within one game version. Steam client entry and rollback across game versions remain unverified.

## Add a node

| Information | Question for the user | How to find or check it |
| --- | --- | --- |
| Address of the new computer | Which private IP address does it have, and which user do you use there? | `ip -4 -br addr` on that computer |
| Access | Can you sign in there with an SSH key from the first node? If not, see step 1. | `ssh -o BatchMode=yes <user>@<address> true` works without a question |
| Address of the first node | Do not ask | `kubectl get nodes -o wide`, column `INTERNAL-IP` |
| Name | Do not ask. It has to differ from the other nodes. | `hostname` on the new computer. Change it with `sudo hostnamectl set-hostname <name>`. |
| System | Do not ask | `. /etc/os-release; echo $VERSION_ID; uname -m; grep -i microsoft /proc/sys/kernel/osrelease` |
| Other use | Does K3s, Docker or another Kubernetes run there? | `ss -lnt` must not show port 10250. |
| Rights | Does `sudo` ask for a password there? If a coding assistant does the steps, save it on that computer as in step 1. It does not belong into the chat. | `sudo -n true` works without a password |

**1. Prepare the access.** Only you can do this step, because it needs your passwords. Run it in your own terminal on the first node. Keep the existing key if there is one.

```sh
[ -e ~/.ssh/id_ed25519 ] || ssh-keygen -t ed25519
ssh-copy-id <user>@<address of the new computer>
```

For a coding assistant, leave the passphrase of the key empty. A key with a passphrase works only with `ssh-agent`.

If a coding assistant should do the other steps and `sudo` needs a password on the new computer, save it there. Sign in with `ssh` and run the command from [Manage servers with a coding assistant](operate.md#manage-servers-with-a-coding-assistant), after `mkdir -p -m 700 ~/.astroneer`.

**2. Open the firewall between the nodes.** Skip this if `sudo ufw status` says `inactive` on both computers. Otherwise run it on each computer with the address of the other one. Never forward TCP 6443, TCP 10250 or UDP 8472 in your router.

```sh
sudo ufw allow from <address of the other computer>
sudo ufw allow from 10.42.0.0/16
sudo ufw allow from 10.43.0.0/16
```

**3. Hand over the token.** Run this on the first node. The token goes directly to the other computer and does not appear on the screen. Whoever has it can join the cluster, so do not copy it anywhere else.

```sh
sudo cat /var/lib/rancher/k3s/server/node-token | ssh <user>@<address of the new computer> 'umask 077; cat > ~/join-token'
echo ~/.astroneer          # needed in the next step
k3s --version              # needed in the next step
```

**4. Join the new computer.** Run this there. The first command creates the folder for the worlds. K3s uses the same path on every node, so take the folder that step 3 showed, also when your user has another name here. Take the version from step 3 too. It has to be the same on all nodes.

```sh
sudo install -d -m 700 -o "$(id -un)" <folder of step 3>
sudo install -D -m 600 ~/join-token /etc/rancher/k3s/join-token && rm ~/join-token
curl -fsSL https://get.k3s.io -o k3s-install.sh
sudo env INSTALL_K3S_VERSION=v1.35.5+k3s1 K3S_URL=https://<address of the first node>:6443 \
  K3S_TOKEN_FILE=/etc/rancher/k3s/join-token sh k3s-install.sh agent
```

**5. Check it on the first node.** After a minute the new node has to be `Ready`.

```sh
kubectl wait --for=condition=Ready node/<name> --timeout=120s
kubectl get nodes -o wide
```

If it is not `Ready`, look at `sudo journalctl -u k3s-agent -n 50 --no-pager` on the new computer. The usual reasons are a firewall between the computers, two computers with the same name, and a wrong address.

## Install Longhorn

| Information | Question for the user | Default |
| --- | --- | --- |
| Number of copies | On how many computers should each world be? | The number of nodes, at most 3. The file below has 2. |
| Space | Do not ask. Longhorn reserves 5 GiB for each server on each node with a copy and leaves 30 % of the disk free. | `df -h /var/lib` on every node |

**1. Prepare every node,** also the first one. The file system of `/var/lib` has to be ext4 or XFS.

```sh
sudo apt-get install -y open-iscsi
sudo systemctl enable --now iscsid
df -T /var/lib
```

**2. Install it from the first node.** K3s has a built-in installer for such programs. Save this as `longhorn.yaml` in any folder there and set both numbers to the number of copies.

```yaml
apiVersion: helm.cattle.io/v1
kind: HelmChart
metadata:
  name: longhorn
  namespace: kube-system
spec:
  repo: https://charts.longhorn.io
  chart: longhorn
  version: 1.13.1
  targetNamespace: longhorn-system
  createNamespace: true
  valuesContent: |-
    persistence:
      defaultClass: false
      defaultClassReplicaCount: 2
    defaultSettings:
      defaultReplicaCount: 2
```

```sh
kubectl apply -f longhorn.yaml
```

**3. Check it.** This can take 10 minutes. Every Pod has to be `Running`, every node `READY` and `SCHEDULABLE`, and the class `longhorn` has to exist.

```sh
kubectl get pods -n longhorn-system
kubectl get nodes.longhorn.io -n longhorn-system
kubectl get storageclass longhorn
```

## Install OpenEBS

This installs only Local PV Hostpath. There is nothing to ask except whether the user really needs it. See [Choose a storage](#choose-a-storage).

Save this as `openebs.yaml` on the first node:

```yaml
apiVersion: helm.cattle.io/v1
kind: HelmChart
metadata:
  name: openebs
  namespace: kube-system
spec:
  repo: https://openebs.github.io/openebs
  chart: openebs
  version: 4.6.2
  targetNamespace: openebs
  createNamespace: true
  valuesContent: |-
    engines:
      local:
        lvm:
          enabled: false
        zfs:
          enabled: false
      replicated:
        mayastor:
          enabled: false
    loki:
      enabled: false
    alloy:
      enabled: false
```

```sh
kubectl apply -f openebs.yaml
kubectl get pods -n openebs                  # Running after a few minutes
kubectl get storageclass openebs-hostpath
```

## Put a new server on another node or storage

Add these lines to `~/.astroneer/.env` together with the [other settings of the new server](assistant.md#add-servers), then run the installer again as described there.

```ini
SERVER_2_NODE=astro-2
STORAGE_CLASS=longhorn
```

- `SERVER_2_NODE` is a name from `kubectl get nodes`. It matters for storage that belongs to one node. With Longhorn, Kubernetes chooses the node of the game. WSL does not support this setting.
- `STORAGE_CLASS` applies to all worlds that this and later runs create, as long as the line is in the file. Worlds that exist stay where they are.
- When the storage or the node does not exist, the installer stops before it changes a server and names the ones it found.

```sh
kubectl get pv -o custom-columns='WORLD:.spec.claimRef.name,STORAGE:.spec.storageClassName,NODE:.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].values[0]'
```

This shows the storage and node of every world. `<none>` means that the world is not tied to a node. The settings file of a server is with its world. When that is not `~/.astroneer/storage` of the first node, change [game settings](settings.md) in the **Server Admin** menu of the game.

## Move a world

A world moves to another storage or node through a backup. With `--with-settings` its settings, password and admins move too. The server is off during the move. To move several servers, finish all steps for one before you start with the next.

| Information | Question for the user | How to find it |
| --- | --- | --- |
| Server | Which server should move? | `astroctl list` |
| Target | To which storage or node? | `kubectl get storageclass`, `kubectl get nodes` |
| Number of the server | Do not ask | `cat ~/.astroneer/setup/servers.env` |
| Settings file | Only what is missing. The user enters a key or password in the file, not in the chat. The installer runs in step 3, after the old world is gone, so check this before step 1. | [Settings that every run needs](assistant.md#information-for-each-task) |
| Game image, CPU and memory | Do not ask. Write them down before step 2, because the new server starts with the defaults. | `kubectl -n astro-servers get statefulset <ID> -o jsonpath='{.spec.template.spec.containers[?(@.name=="game")].image}{" "}{.spec.template.spec.containers[?(@.name=="game")].resources}{"\n"}'` |
| Time | May the server be offline for up to 30 minutes? | `astroctl players <ID>` |
| Approval | The old copy of the world is deleted after the backup. Is that all right? | Required |

The example moves the server `factory` with the number 1.

**1. Stop it and back it up.** Skip the first command if the server is stopped already. The last command only shows what is in the backup.

```sh
astroctl stop factory --wait
astroctl backup factory --context $ctx --file ~/.astroneer/backup/factory-move.tar.gz &&
  astroctl restore factory --context $ctx --file ~/.astroneer/backup/factory-move.tar.gz --with-settings
```

Go on only if the backup succeeded and the list has the saves and dates you expect. If the file already exists, it is from an earlier move and has an old world. Then use a new file name in all commands of these steps.

**2. Delete the old world.** This cannot be undone without the backup.

```sh
kubectl -n astro-servers delete statefulset factory
kubectl -n astro-servers delete pvc saved-factory-0
```

**3. Create it in the new place.** Set `STORAGE_CLASS`, or `SERVER_1_NODE` for a node, in `~/.astroneer/.env`. Then run the installer of the installed version without starting the games. It creates an empty world for `factory` and leaves the other servers as they are. If you had chosen another [game image](operate.md#change-the-game-image) or other [CPU and memory requests](operate.md#resource-requests-of-the-game), set them again before step 4.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/download/astroctl-v$(astroctl --version)/ubuntu-setup.sh
bash ubuntu-setup.sh --yes --no-start
```

**4. Bring the world back and start the server.** The restore also replaces the name and password that step 3 set.

```sh
astroctl restore factory --context $ctx --file ~/.astroneer/backup/factory-move.tar.gz --with-settings --apply
astroctl start factory --wait --timeout 1500
astroctl saves factory
```

If step 2, 3 or 4 fails, the backup still has everything. Fix the cause and go on with step 3. Keep the backup until you have joined the server and seen your world. The [table of all worlds](#put-a-new-server-on-another-node-or-storage) shows the new place.

## Remove a node

This is only for computers that you added yourself. In WSL the [uninstaller](install.md#uninstall) removes node 2 together with node 1.

| Information | Question for the user | How to find it |
| --- | --- | --- |
| Node | Which computer should leave? The first node cannot. | `kubectl get nodes` |
| Worlds on it | Where should each of these worlds go? Or may it be deleted? | The table in [Put a new server on another node or storage](#put-a-new-server-on-another-node-or-storage) |
| Time | May the servers on it be offline? If `playit-agent` or `astro-router-relay` runs there, the players of all servers lose the connection for a moment. Without Playit, the relay always runs on the first node. | `kubectl get pods -A -o wide --field-selector spec.nodeName=<name>` |

To delete a world instead of moving it, follow [Delete a single server](astroctl.md#delete-a-single-server). Check storage support before proceeding.

**1. Move the worlds** that are tied to the node with [Move a world](#move-a-world). Stop the other servers that run on it with `astroctl stop <ID> --wait`.

**2. Only with Longhorn: move the copies away.** With two nodes, first set every volume to one copy. Then wait until the last command shows no copy on the node any more.

```sh
for volume in $(kubectl -n longhorn-system get volumes.longhorn.io -o name); do
  kubectl -n longhorn-system patch "$volume" --type=merge -p '{"spec":{"numberOfReplicas":1}}'
done
kubectl -n longhorn-system patch nodes.longhorn.io <name> --type=merge \
  -p '{"spec":{"allowScheduling":false,"evictionRequested":true}}'
kubectl -n longhorn-system get replicas.longhorn.io -o wide
```

**3. Take the node out of the cluster.**

```sh
kubectl drain <name> --ignore-daemonsets --delete-emptydir-data --timeout=300s
kubectl delete node <name>
```

**4. Remove K3s on that computer.**

```sh
sudo /usr/local/bin/k3s-agent-uninstall.sh
```

**5. Start the servers** that you stopped in step 1 with `astroctl start <ID> --wait --timeout 1500`.

If you saved the password for `sudo` on that computer, delete it there with `rm ~/.astroneer/.env`.

The folder from step 4 of [Add a node](#add-a-node) stays on that computer. With Longhorn or OpenEBS, `/var/lib/longhorn` or `/var/openebs` stays too. Delete them only when you are sure that no world in them is needed. On Ubuntu with `ufw`, remove the rules you added.

## Remove a storage

The uninstaller of this project refuses to run while Longhorn or OpenEBS is installed, so remove them first.

| Information | Question for the user | How to find it |
| --- | --- | --- |
| Worlds in it | Move them to the local folder, or delete them after a backup? | The table in [Put a new server on another node or storage](#put-a-new-server-on-another-node-or-storage) |
| Other use | Does another program use it? | `kubectl get pvc -A` |

To delete a world instead of moving it, follow [Delete a single server](astroctl.md#delete-a-single-server). Check storage support before proceeding.

**1.** [Move every world](#move-a-world) to `local-path`. `kubectl get pvc -A` must not show the storage class any more.

**2.** Remove Longhorn. The second command can take several minutes.

```sh
kubectl -n longhorn-system patch settings.longhorn.io deleting-confirmation-flag --type=merge -p '{"value":"true"}'
kubectl -n kube-system delete helmchart longhorn
kubectl delete namespace longhorn-system
```

Or remove OpenEBS:

```sh
kubectl -n kube-system delete helmchart openebs
kubectl delete namespace openebs
```

**3.** Check that nothing is left. The data folders `/var/lib/longhorn` and `/var/openebs` can stay on the nodes.

```sh
kubectl get namespaces
kubectl get storageclass
```

Before you [uninstall everything](install.md#uninstall), move the worlds into a backup with `astroctl backup` or to `local-path`. The uninstaller only backs up worlds in the local folder and stops when a world is somewhere else.
