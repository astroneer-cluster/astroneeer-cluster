---
name: astroneer-cluster
description: Add or remove a K3s node, install or remove Longhorn, OpenEBS or another storage for the Astroneer worlds, choose where a new server keeps its world, and move a world to another storage or node. Explain repeated Steam downloads and game file storage. Use for requests such as 노드 추가, 노드 삭제, 저장소 변경, PVC, 롱혼, Longhorn, OpenEBS, 월드 이동 or 게임 파일 공유.
---

# Nodes and storage of the cluster

## Read the manual first

The page `cluster.md` has the questions, commands and checks for every task here. The manual of the installed version is on this computer, in `en`, `ko` and `ja`:

```sh
cat "$(npm root -g)/@mirolab/astroctl/manual/en/cluster.md"
```

Follow its steps in the given order. The versions in it are the ones that were tested, so do not replace them with newer ones on your own.

## Fill the gaps before you start

1. Look at the cluster:

   ```sh
   kubectl get nodes -o wide
   kubectl get storageclass
   kubectl get pvc -A
   astroctl list
   ```

2. Each task in `cluster.md` starts with a table of the information it needs. Find out what a command can tell and ask for the rest in one message.
3. When the user does not know which storage to take, recommend one. With one computer that is `local-path`. With two or more nodes and servers that should move between them it is Longhorn. OpenEBS Local PV Hostpath has no advantage for the games unless the user already works with it.
4. Say what the user should not expect: servers do not start on another node by themselves after a failure, copies in Longhorn are no backup, and playing on a second node was not tested.
5. Show one plan with all steps, the computer of each step and the time without the servers. One approval of it is enough for the steps in it, except for the deletion of a world. Ask for that one again when the backup is written and checked.

## Repeated game downloads

For a download question, use read-only checks. Get the server ID and context first. Compare the Pod UID, restart count and mounts of the game container. A new Pod can have the same name. Use the startup logs to confirm a Steam download.

```sh
kubectl --context CONTEXT -n astro-servers get pod SERVER-0 -o jsonpath='{.metadata.uid}{"\n"}{.status.containerStatuses[?(@.name=="game")].restartCount}{"\n"}{.spec.containers[?(@.name=="game")].volumeMounts}{"\n"}'
kubectl --context CONTEXT -n astro-servers logs SERVER-0 -c game --tail=100
```

If the game container restarted, check its preceding log with `--previous`. The last 100 lines may omit the download. Report when the available logs cannot confirm it.

The default installer keeps the world and settings on a dedicated PVC. A fresh Pod downloads the game files again. Longhorn replication of the world does not change this. Check the actual mounts before explaining a download.

From astroctl 0.13.0 the package includes the optional shared-build helper. Check the version, node count, storage class and game image first. Explain the procedure in the installed `cluster.md` on request. The operator runs the helper and chooses when to switch each stopped server. Updating the CLI or running `astroctl init` does not switch servers. If a server already uses a shared build, check `prepare-build` logs and the selected version before and after an installer update.

## Commands on another computer

The user prepares the access in their own terminal, as step 1 of "Add a node" says: an SSH key, and the password for `sudo` in `~/.astroneer/.env` **on the other computer**, if `sudo` needs one there. Ask for both at the start and wait until the user says that they are done. Then check them and copy the program that hands the password to `sudo`:

```sh
ssh -o BatchMode=yes USER@HOST 'sudo -n true'          # works: no password needed, skip the rest
ssh USER@HOST 'mkdir -p -m 700 ~/.astroneer/.agents'
scp ~/.astroneer/.agents/askpass USER@HOST:.astroneer/.agents/askpass
ssh USER@HOST 'SUDO_ASKPASS=~/.astroneer/.agents/askpass sudo -A true'
```

In the steps of the manual write `SUDO_ASKPASS=~/.astroneer/.agents/askpass sudo -A` instead of `sudo`, here and there. For several commands at once:

```sh
ssh USER@HOST 'cat > ~/step.sh; bash ~/step.sh < /dev/null; code=$?; rm ~/step.sh; exit $code' <<'END'
set -eu
export SUDO_ASKPASS=~/.astroneer/.agents/askpass
sudo() { command sudo -A "$@"; }
sudo ufw status
END
```

Each of your commands may run in a new shell. Set `KUBECONFIG` and `ctx` again, or write the values into the command.

The token of the cluster goes through a pipe, so that it appears in no output. Never print it.

## Rules

- To delete an individual server and its world, follow `astroneer-manage` and the `astroctl delete` preview. Only node-bound K3s local-path storage with reclaim policy `Delete` qualifies. Never use the claim removal step of a migration to bypass a refusal.
- `kubectl` may change what the steps of `cluster.md` name, after the approval of the user. Nothing else.
- Before a claim, a node or a storage is deleted, name every world on it and where its backup is. Check the backup with `astroctl restore SERVER --context CONTEXT --file FILE`, which shows the saves in it and changes nothing.
- Never use `--force` with a Pod, and never remove a finalizer. Both can make two games write to one world.
- Do one node at a time. Go on only when every node is `Ready` again.

## Result

Report the nodes, the storage and the node of every world with the table command of `cluster.md`, the backups you made, and what you did not test, such as joining a server on the new node.

Manual: [English](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/cluster.md), [Korean](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ko/cluster.md), [Japanese](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ja/cluster.md)
