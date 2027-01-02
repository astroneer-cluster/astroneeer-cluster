# astroctl and Astroneer Cluster

[![npm version](https://img.shields.io/npm/v/@mirolab/astroctl)](https://www.npmjs.com/package/@mirolab/astroctl)
[![npm downloads](https://img.shields.io/npm/dm/@mirolab/astroctl)](https://www.npmjs.com/package/@mirolab/astroctl)
[![Node.js](https://img.shields.io/node/v/@mirolab/astroctl)](https://nodejs.org/)
[![CLI checks](https://github.com/astroneer-cluster/astroneeer-cluster/actions/workflows/cli.yml/badge.svg?branch=main)](https://github.com/astroneer-cluster/astroneeer-cluster/actions/workflows/cli.yml)
[![K3s contracts](https://github.com/astroneer-cluster/astroneeer-cluster/actions/workflows/k3s.yml/badge.svg?branch=main)](https://github.com/astroneer-cluster/astroneeer-cluster/actions/workflows/k3s.yml)
[![GitHub issues](https://img.shields.io/github/issues/astroneer-cluster/astroneeer-cluster)](https://github.com/astroneer-cluster/astroneeer-cluster/issues)
[![License](https://img.shields.io/github/license/astroneer-cluster/astroneeer-cluster)](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/LICENSE)
[![Sponsor](https://img.shields.io/badge/Sponsor-%E2%9D%A4-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/smallmiro)

Run ASTRONEER dedicated servers on K3s and manage them with the `astroctl` CLI.

**User manual:** [English](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/README.md) · [한국어](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ko/README.md) · [日本語](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ja/README.md)

**Coding assistants:** Claude Code, Codex and Antigravity can [install and manage the servers for you](#use-claude-code-codex-or-antigravity).

**Project home:** [https://github.com/astroneer-cluster](https://github.com/astroneer-cluster) has the network setup guide, architecture and all service repositories.

## Install everything on Ubuntu or WSL 2

On x86_64, one command installs K3s, astroctl, an optional Playit agent and your game servers on Ubuntu 24.04, either under WSL 2 or installed directly. Ubuntu 26.04 is supported under WSL 2 with one node.

**ARM64 installation**

The astroctl 0.19.0 installer accepts a single Ubuntu 24.04 ARM64 node with systemd and static worlds on `local-path`. New static servers on ARM64 and x86_64 use [game v0.1.2](https://github.com/astroneer-cluster/astro-game-server/releases/tag/v0.1.2) with Wine 11.23. Existing servers keep their images. An ARM64 server upgraded to v0.1.1 reached readiness and answered UDP probes from the Mac. The [OrbStack Steam rejoin test](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/verification/arm64-orbstack.md) used a separate Wine 11.19 build and a temporary Mac UDP relay. ARM64 WSL and multi-node setups are unsupported. External direct access and Playit on ARM64 remain unverified.

1. Create a [Playit](https://playit.gg) agent and one UDP port per server, as one tunnel with several ports or as separate tunnels, with [these tunnel settings](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md#2-set-up-playit). From version 0.13.0 you can leave Playit out and [connect directly](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md#connect-without-playit) to UDP ports of the computer.
2. In Ubuntu, run the installer as a regular user with `sudo` rights.

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | bash
```

The installer asks for the Playit key if you use Playit, the number of game servers, their management IDs, names and passwords. It installs required Ubuntu packages and Node.js, then shows a summary and waits for confirmation before it sets up K3s. If a step fails, fix the cause and run the same command again.

It speaks English, Korean or Japanese and defaults to English. To choose one, set `ASTROCTL_LANG` to `en`, `ko` or `ja` for the `bash` after the pipe:

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | ASTROCTL_LANG=ja bash
```

Add options after `bash -s --`, for example `| bash -s -- --help`.

| Option | Effect |
| --- | --- |
| `--config FILE` | Read answers from a [`KEY=value` file](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md#install-without-questions) |
| `--yes` | Use defaults for missing answers and skip confirmation. The default is **no server password** |
| `--no-start` | Deploy without starting the games |

To read the script before running it:

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh
less ubuntu-setup.sh
bash ubuntu-setup.sh
```

New worlds are stored in `~/.astroneer/storage` and backups in `~/.astroneer/backup`. Worlds of installations made before 0.7.0 can be in `/var/lib/rancher/k3s/storage`.

With the released installer, stopping and starting a server creates a new Pod. It downloads the game files again and opens the world on its own volume. [Choosing storage](manual/en/cluster.md#choose-a-storage) explains what Longhorn replicates.

From astroctl 0.13.0 the package includes the [optional shared-build procedure](scripts/k3s/README.md#shared-steam-builds) for static K3s servers. An operator can prepare a build once and switch stopped servers individually. Updating the CLI alone leaves their deployments in place. See the [storage guide](manual/en/cluster.md) and [two-node measurements](scripts/k3s/README.md#two-node-verification).

The [installation manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md) lists the tested environments and explains how to join from Steam.

### Uninstall

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh | bash
```

The script asks first whether to back up the worlds, lists what it will delete and starts after you confirm. It removes the game servers, K3s, Playit, astroctl and their files, on WSL also the automatic start in Windows. [What stays](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/install.md#uninstall) is in the manual.

## Use Claude Code, Codex or Antigravity

The [manual for coding assistants](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/assistant.md) covers everything from the installation to the removal. It is also there in [Korean](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ko/assistant.md) and [Japanese](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/ja/assistant.md). The assistant asks for all the information it needs at once and prepares the settings file `~/.astroneer/.env`. You enter the keys and passwords there, not in the chat. The assistant does the rest.

**Before the installation**, start the assistant in an empty folder in Ubuntu and write:

```text
Read https://raw.githubusercontent.com/astroneer-cluster/astroneeer-cluster/main/manual/en/assistant.md
and install ASTRONEER servers on this computer. First ask me for everything you need.
```

**After the installation**, start it in `~/.astroneer`. The installer has put instructions and skills for all three programs there.

```sh
cd ~/.astroneer
claude        # or codex, agy
```

| Skill | What it does |
| --- | --- |
| `astroneer-monitor` | Check for updates, show the state, players, saves and logs, and find the cause of lag. It changes nothing. |
| `astroneer-manage` | Start, stop and save servers, back up and restore worlds, delete one server after backup, manage admins and players |
| `astroneer-setup` | Add servers, update, remove everything |
| `astroneer-cluster` | Add and remove nodes, install Longhorn or OpenEBS, move worlds and explain repeated game downloads |

Claude Code and Antigravity call a skill with `/astroneer-manage`, Codex with `$astroneer-manage`. You can also just say what you want:

| You say | What happens |
| --- | --- |
| "Add a game server called Moon Base for 4 players." | The assistant asks for the management ID, the owner and whether you want a password. Then it runs the installer. |
| "Make this person an admin: `https://steamcommunity.com/profiles/…`" | It shows the steps and restarts the server after your approval. |
| "Only my friends may join." | It asks for their names, puts them on the list and turns on the whitelist. |
| "Back up all worlds, then update the servers." | It asks when the servers may be offline, saves the worlds and updates. |
| "Delete the server factory and its world." | It checks the maintenance window, verifies a backup and asks for approval before deleting the selected server and world. |
| "Use my second computer as a node and keep the worlds on both." | It asks for the address and the number of copies, joins the computer and installs Longhorn. |
| "Remove everything but keep the worlds." | It backs up the worlds, shows what it will delete and waits for your approval. |

The settings file and the skills `astroneer-setup` and `astroneer-cluster` need astroctl 0.11.0 or later. The files for Antigravity follow its documentation and are not tested yet.

## Install only the CLI

Use Node.js 22.14 or later. The package includes the K3s templates for its version.

```sh
npm install -g @mirolab/astroctl
astroctl --help
```

Help, results and error messages follow your language in English, Korean or Japanese and default to English. To choose one, set `ASTROCTL_LANG` to `en`, `ko` or `ja`.

| Task | Command |
| --- | --- |
| Sign in to the management API | `astroctl auth login --url https://HOST --token-file FILE --ca FILE` |
| List servers and check one (`factory` is the default ID) | `astroctl list`, `astroctl status factory` |
| Check CLI and image updates | `astroctl updates --context NAME` |
| Preview deletion of one server and its world | `astroctl delete factory --context NAME` |
| Start, save and stop a game | `astroctl start factory --wait --timeout 1500`, `astroctl save factory --wait`, `astroctl stop factory --wait` |
| Make a Steam account an admin of a server | `astroctl admin factory PROFILE_URL --context NAME --apply` |
| Back up a world to a `tar.gz` file and restore it | `astroctl backup factory --context NAME`, `astroctl restore factory --context NAME --file FILE` |
| Replace the game image of a stopped server | `astroctl cluster upgrade factory --context NAME --image IMAGE@sha256:DIGEST` |
| Find the cause of lag | `astroctl doctor --context NAME --performance factory` |
| Prepare files for coding assistants | `astroctl init` |
| Inspect a cluster | `astroctl cluster status --context NAME` |
| Prepare deployment files | `astroctl cluster install` |

`cluster install` writes files under `~/.astroneer/cluster`, keeps existing settings and does not change a cluster. Game commands use the HTTPS API and need no Kubernetes access. The manual lists [all commands](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/astroctl.md).

## Documents

| Document | Contents |
| --- | --- |
| [User manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/README.md) (English, Korean, Japanese) | Coding assistants, installation, operation, server settings, nodes and storage, commands and troubleshooting |
| [Development documents](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/README.md) | Requirements, contracts, design, guides and test procedures |
| [K3s deployment templates](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md) | Use the templates on your own cluster |
| [Managed Kubernetes deployment guides](deploy/README.md) | Prepare and verify a static site on GKE Autopilot or EKS Fargate |
| [Docker Compose](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/guides/dedicated-server.md) | Run servers without Kubernetes |
| [Release notes](https://github.com/astroneer-cluster/astroneeer-cluster/releases) (Korean) | Changes and upgrade steps for each version |

## Contributing and license

Report problems in the [issue tracker](https://github.com/astroneer-cluster/astroneeer-cluster/issues). See [Contributing](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/CONTRIBUTING.md) for local checks and review steps. This repository uses the [MIT license](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/LICENSE).
