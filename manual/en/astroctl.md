# astroctl commands

English · [한국어](../ko/astroctl.md) · [日本語](../ja/astroctl.md)

`astroctl` manages your game servers. If you used the installer, it is already installed and signed in. This page explains how to use it from another computer and lists the commands. For everyday use, see [Operation](operate.md).

## Choose a command in the terminal

Run `astroctl` without arguments in a terminal. Choose by name or number, enter the required values and options, then check the command before running it. Use `>` and `<` to change pages, `0` to go back, `?` for help and `q` to quit. The shell returns after one operation.

Commands entered directly also show their current step and elapsed time. Use `--wait` to follow a start or stop to completion. The menu selects it by default. Redirected output and `--json` skip the interactive display.

For structured results in scripts, use `--json`. Without it, the command prints a readable report even when redirected. A queued save shows its operation ID and the command to follow it to completion.

## Install only the CLI

You need Node.js 22.14 or later.

```sh
npm install -g @mirolab/astroctl
astroctl --version
astroctl init
```

`init` creates the settings folder and the [files for coding assistants](operate.md#manage-servers-with-a-coding-assistant). The folder is `--home`, `ASTRONEER_HOME` or `~/.astroneer`, in this order. Run the same commands to update. On a computer that you set up with the installer, use `sudo env PATH="$PATH" npm install -g @mirolab/astroctl@latest && astroctl init`.

npm updates the CLI and the bundled tools. Run `astroctl init` as the installation owner with the same home folder. It refreshes the assistant instructions and skills and lists local edits it kept. Merge those edits by hand and start a new assistant session. To switch existing servers, follow [Share game files](cluster.md#share-game-files).

To choose the language for help, results and errors, set `ASTROCTL_LANG=en`, `ko` or `ja` in the private `.env` file in your installation directory. The CLI looks in the directory selected by `--home`, then `ASTRONEER_HOME`, then `~/.astroneer`. It ignores symbolic links and reads only the language setting. A blank value uses your system locale, with English as the fallback.

To override the file in your shell, run this command.

```sh
export ASTROCTL_LANG=en      # en, ko, ja
```

## Check for updates

`astroctl updates` compares your CLI with the latest stable version on npm. Add `--context` to compare the images configured in K3s with the project’s reviewed release list. It checks the API, controller and relay separately, plus the checker and game image of each server, including stopped servers.

```sh
astroctl updates
astroctl updates --context astroneer
astroctl --json updates --context astroneer
```

Use `astro-wsl` on WSL. In a terminal, `astroctl cluster status --context astroneer` also shows notices using release information cached for up to six hours. Run `astroctl updates` with the context for a fresh check. Checking never installs anything.

In JSON, `available` means a newer release exists and `installed` means you have the current version or a newer one. Check `unknown` versions manually. For `unavailable` or entries in `errors`, check network access and Kubernetes permissions before trying again.

For the CLI, follow [Install only the CLI](#install-only-the-cli). For service images, review the release links and compare the digests with the [installer](install.md#run-it-again-and-update) before rerunning it. [Change the game image](operate.md#change-the-game-image) separately.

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
- The installer keeps its tokens and certificates in `~/.astroneer/pki`. The management API listens on port 443 of that computer. To use it from another computer, that port must be reachable and the host name must point to it. From version 0.13.0 the address of that computer works as well, see [Manage from another computer](operate.md#manage-from-another-computer).
- `astroctl auth logout` deletes only the profile on this computer. The token stays valid.

| Permission | Allows |
| --- | --- |
| `view` | See the state, the players and the saves |
| `operate` | The same, and start, stop and all game commands |
| `servers:create` | Register new servers. It works only on sites with dynamic creation, which is off in the default installation. |

## Add one game server

If `astroctl create --help` lists `--context`, run this on the Ubuntu host where you installed the cluster. Replace `moon` with a new server ID. On WSL use `astro-wsl` instead of `astroneer`.

```sh
astroctl create moon --context astroneer
```

Run it in a terminal when nobody is playing. The relay can briefly interrupt connections. The command adds and starts only the new game. If you share game files, follow the [shared files instructions](cluster.md) before adding a server.

1. **Playit**. Enter the public IPv4 address and UDP port of a free tunnel on the installed agent. If the agent is missing, complete [Playit setup](install.md) first. If there is no free tunnel, add one to that agent in Playit and rerun the command.
2. **UPnP**. On a single native Ubuntu node, review the initial IP allowlist and confirm the router rule separately. The command checks the mapping after adding it.
3. **Manual forwarding**. On a single native Ubuntu node, confirm the public IPv4 address and allowlist. Add the displayed UDP rule on the router, using the same external and internal port and the displayed LAN address.

In Steam, open **View ? Game Servers ? Favorites** and add the displayed address and port. Test from outside the LAN. For dynamic registration through the API, omit `--context` and use `astroctl create moon --wait` with the grant above.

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
| `astro-router` | Management API, the controller for start and stop, the UDP relay and, if you use it, the Playit agent |
| `kube-system` | DNS, Traefik and storage of K3s |

Game traffic goes over UDP from the Playit agent, or without Playit from a port of the computer, to the relay and then to the game. Management requests use only HTTPS on TCP port 443. The management port of the game (RCON) is not reachable from outside.

## Delete a single server

**Plan a maintenance window for the whole site.** During backup and deletion, the management API, controller and UDP relay stop for all servers. Keep players out and pause installer runs, automated deployment and other changes. A failure can extend the outage until the operator recovers the site.

Run as the Kubernetes operator with the installation home and a private backup folder outside the cluster. If any game is running, sign in to the matching API. The CLI checks its certificate and refuses deletion if anyone is online, the player count is unknown or another operation is in progress.

- Installer servers need the standard layout and matching `setup/servers.env`.
- Servers created through the API need a successful registration and a ready controller with retirement support (astro-router v0.2.2). Pin the image by digest and allow the operator to run the capability check in each control Pod.
- The world needs a K3s `local-path` volume bound to one node with reclaim policy `Delete`. Longhorn, OpenEBS and retained volumes are unsupported.

**Preview first.** Replace `factory` with the exact server ID and `astroneer` with your context (`astro-wsl` on WSL).

```sh
astroctl delete factory --context astroneer --preview
```

In a terminal, omit `--preview` to review the plan, approve the interruption for all servers and type the exact ID. Pressing Enter alone or entering a different ID cancels deletion. The command checks the server and storage again after approval. For automation, repeat the same ID after `--confirm` as follows.

```sh
astroctl delete factory --context astroneer --maintenance --apply --confirm factory
```

The command stops the game, compares the backup with the offline world, verifies its saves and SHA-256, then deletes the server and checks that both the claim and volume are gone. Keep the reported archive private, by default in `~/.astroneer/backup`. It includes passwords. Check the remaining servers with `astroctl cluster status --context astroneer`.

The ID and port stay reserved. The Playit tunnel stays in your account, and port forwarding stays in your router. After deleting an installer server, check the new numbering in `setup/servers.env` and match `SERVER_COUNT` and the numbered settings in `.env` before using the installer again. After the last installer server, the relay stays stopped until you install a new server.

**If interrupted**, preserve the backup and inspect cluster status. A failed backup can leave the game stopped. If the `astroctl-deletion` lock remains in `astro-router`, have the operator compare the backup digest and recorded resources with the cluster before recovery. Never remove the lock or a finalizer just to retry.

## Deploy to your own K3s

To deploy to an existing K3s cluster or to change the structure, read the development documents. They are available in English and Korean only.

- [K3s deployment templates](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md): the files from `astroctl cluster install`, certificates and storage
- [List of development documents](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/README.md)
