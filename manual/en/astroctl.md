# astroctl commands

English · [한국어](../ko/astroctl.md) · [日本語](../ja/astroctl.md)

`astroctl` manages your game servers. If you used the installer, it is already installed and signed in. This page explains how to use it from another computer and lists the commands. For everyday use, see [Operation](operate.md).

## Install only the CLI

You need Node.js 22.14 or later.

```sh
npm install -g @mirolab/astroctl
astroctl --version
astroctl init
```

`init` creates the settings folder and the [files for coding assistants](operate.md#manage-servers-with-a-coding-assistant). The folder is `--home`, `ASTRONEER_HOME` or `~/.astroneer`, in this order. Run the same commands to update. On a computer that you set up with the installer, use `sudo env PATH="$PATH" npm install -g @mirolab/astroctl@latest && astroctl init`.

Help and results follow the language of your system in English, Korean or Japanese. Any other language uses English. To choose one, add this to `~/.bashrc`.

```sh
export ASTROCTL_LANG=en      # en, ko, ja
```

## Check for updates

`astroctl updates` checks the CLI version on npm. Add a context to compare deployed images with the reviewed image list. This includes the controller and relay separately, plus each game's checker and game image, even when the server is stopped.

```sh
astroctl updates
astroctl updates --context astroneer
astroctl --json updates --context astroneer
```

Use `astro-wsl` for the WSL installer. Unknown images need a manual check. Review the linked release and check the installer's pinned version before updating. An interactive `astroctl cluster status` also shows available updates, using public release information cached for up to six hours. The check leaves the installation as it is.

## Sign in

You need the HTTPS address of the management API and a token file from the administrator of the server. If the server uses a private certificate, ask for the CA certificate too. You need no Kubernetes access to manage games.

```sh
chmod 600 /secure/operator
astroctl auth login --url https://astro.example.test --token-file /secure/operator --ca /secure/ingress-ca.crt
astroctl auth status
astroctl list
```

- The address is only `https://hostname`, with a port if needed. Do not add `/api`.
- The profile stores the address and the file paths. Do not write the token itself into a command.
- The installer keeps its tokens and certificates in `~/.astroneer/pki`. The management API listens on port 443 of that computer. To use it from another computer, that port must be reachable and the host name must point to it.
- `astroctl auth logout` deletes only the profile on this computer. The token stays valid.

| Permission | Allows |
| --- | --- |
| `view` | See the state, the players and the saves |
| `operate` | The same, and start, stop and all game commands |
| `servers:create` | Register new servers. It works only on sites with dynamic creation, which is off in the default installation. |

## Game commands

| Task | Command |
| --- | --- |
| Servers, state, players, saves | `astroctl list`, `status factory`, `players factory`, `saves factory` |
| Start, stop, restart | `start factory`, `stop factory`, `restart factory` |
| Save, save under another name | `save factory`, `save factory MyWorld` |
| Remove a player | `kick factory <player ID>`. `players` shows the ID. |
| Turn the whitelist on or off | `whitelist factory on`, `whitelist factory off` |
| Change the category of a player | `category factory <name> whitelisted`. The name may contain only ASCII characters. For admins use [`admin`](operate.md#add-an-admin). |
| Load a saved world | `world load factory MyWorld`. Players can be disconnected, so save first. |
| Create a world | `world create factory MyWorld`. With version 1.47.12.0 the game stopped in a test, so [back up](operate.md#back-up-and-restore-a-world) first. |
| Look up an operation | `operation factory <operation ID>` |

- `--wait` waits for the result, for up to 600 seconds. Change the limit with `--timeout <seconds>`. Use `--timeout 1500` for a start.
- If you get no answer, look the operation up with `operation` first. To send the same request again, use the same `--key`, so that it does not run twice.
- `shutdown` ends only the game process, which starts again. Use `stop` to stop a server.

For automation, use `--json` and the exit code. Field names and states in JSON are the same in every language. Sentences such as `findings` and `error` follow the language, so do not evaluate them.

## Look at and manage the cluster

These commands need `kubectl` and a kubeconfig. The installer creates the context `astro-wsl` in WSL and `astroneer` on Ubuntu without WSL.

| Task | Command |
| --- | --- |
| Explain the structure, without a connection | `astroctl cluster explain` |
| Overall state | `astroctl cluster status --context $ctx` |
| Namespaces and ports | `astroctl cluster namespaces --context $ctx`, `astroctl cluster ports --context $ctx` |
| Check for problems | `astroctl doctor --context $ctx`, `astroctl cluster verify --context $ctx` |
| [Find the cause of lag](operate.md#find-the-cause-of-lag) | `astroctl doctor --context $ctx --performance factory` |
| [Back up and restore](operate.md#back-up-and-restore-a-world), [add an admin](operate.md#add-an-admin) | `astroctl backup`, `astroctl restore`, `astroctl admin` |
| [Change the game image](operate.md#change-the-game-image) | `astroctl cluster upgrade` |
| Check for the Playit agent key | `astroctl playit status --context $ctx` |

Commands that look at the cluster never show the content of Secrets. Commands that change servers or settings show a plan first and run only with `--apply`. `astroctl backup` runs at once. It saves the game and uses a temporary Pod.

| Namespace | Purpose |
| --- | --- |
| `astro-servers` | One Pod per server, with the game and its health checker, and the storage of the worlds |
| `astro-router` | Management API, the controller for start and stop, the UDP relay and the Playit agent |
| `kube-system` | DNS, Traefik and storage of K3s |

Game traffic goes over UDP from the Playit agent to the relay and then to the game. Management requests use only HTTPS on TCP port 443. The management port of the game (RCON) is not reachable from outside.

## Delete a single server

Run the preview first. Check the server ID, cluster, storage and affected services. Use a maintenance window with no players on any server. The API and UDP relay are offline for the entire backup and deletion. If cleanup fails, the outage can continue until the operator recovers the site.

Use the installer’s standard static layout or a completed API registration with a controller that supports retirement. Only verified K3s local-path storage with a Delete reclaim policy is supported. The last static relay stays stopped until a new server is installed.

```sh
astroctl delete factory --context astroneer
astroctl delete factory --context astroneer --maintenance --apply --confirm factory
```

The command stops the selected game, verifies a backup outside the cluster, then removes the server and its world. It keeps the backup. A deleted server's port is not automatically assigned to another server. If deletion stops after the maintenance lock is recorded, keep the backup and inspect the reported state before resuming work.

## Deploy to your own K3s

To deploy to an existing K3s cluster or to change the structure, read the development documents. They are available in English and Korean only.

- [K3s deployment templates](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md): the files from `astroctl cluster install`, certificates and storage
- [List of development documents](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/README.md)
