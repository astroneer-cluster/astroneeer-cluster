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

**Project home:** [https://github.com/astroneer-cluster](https://github.com/astroneer-cluster) has the network setup guide, architecture and all service repositories.

## Install everything on Ubuntu or WSL 2

One command installs K3s, astroctl, the Playit agent and as many game servers as you choose on Ubuntu 24.04 (x86_64), either under WSL 2 or installed directly. Ubuntu 26.04 is supported under WSL 2 with one node.

1. Create a [Playit](https://playit.gg) agent and one UDP port per server, as one tunnel with several ports or as separate tunnels, with [these tunnel settings](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md#2-playit-설정).
2. In Ubuntu, run the installer as a regular user with `sudo` rights.

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | bash
```

The installer asks for the Playit key, the number of game servers, their management IDs, names and passwords. It installs required Ubuntu packages and Node.js, then shows a summary and waits for confirmation before it sets up K3s. If a step fails, fix the cause and run the same command again.

It speaks English, Korean or Japanese and defaults to English. To choose one, set `ASTROCTL_LANG` to `en`, `ko` or `ja` for the `bash` after the pipe:

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | ASTROCTL_LANG=ja bash
```

Add options after `bash -s --`, for example `| bash -s -- --help`.

| Option | Effect |
| --- | --- |
| `--config FILE` | Read answers from a [`KEY=value` file](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md#질문-없이-실행하기) |
| `--yes` | Use defaults for missing answers and skip confirmation. The default is **no server password** |
| `--no-start` | Deploy without starting the games |

To read the script before running it:

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh
less ubuntu-setup.sh
bash ubuntu-setup.sh
```

Worlds are stored in `~/.astroneer/storage` and backups in `~/.astroneer/backup`.

See the [installation manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md) (Korean) for tested environments, joining from Steam, daily operation and troubleshooting.

### Uninstall

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh | bash
```

The script asks first whether to back up the worlds, lists what it will delete and starts after you confirm. It removes the game servers, K3s, Playit, astroctl and their files, on WSL also the automatic start in Windows. [What stays](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md#삭제) is in the manual.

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
| Start, save and stop a game | `astroctl start factory --wait`, `astroctl save factory --wait`, `astroctl stop factory --wait` |
| Make a Steam account an admin of a server | `astroctl admin factory PROFILE_URL --context NAME --apply` |
| Back up a world to a `tar.gz` file and restore it | `astroctl backup factory --context NAME`, `astroctl restore factory --context NAME --file FILE` |
| Inspect a cluster | `astroctl cluster status --context NAME` |
| Prepare deployment files | `astroctl cluster install` |

`cluster install` writes files under `~/.astroneer/cluster`, keeps existing settings and does not change a cluster. Game commands use the HTTPS API and need no Kubernetes access. See the [CLI guide](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/README.md) for sign-in and administrator commands.

## Documents

| Document | Contents |
| --- | --- |
| [Ubuntu installation manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md) (Korean) | One-command installation, Playit settings, operation and troubleshooting |
| [WSL single-node](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/wsl-single-node.ko.md) and [multi-node](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/wsl-multi-node.ko.md) manuals (Korean) | The same setup step by step, backup and restart |
| [astroctl operator guide](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/astroctl.ko.md) (Korean) | Cluster checks, API sign-in, server operations and troubleshooting |
| [K3s deployment](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md) | Templates, overlays, certificates and storage |
| [Multi-node design](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/kubernetes-multinode.md) | Volume migration and node failure recovery |
| [Docker Compose](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/dedicated-server.md) | Run servers without Kubernetes |
| [Integrated SPEC](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/SPEC.md) | APIs, authentication, UDP routing and storage contracts |
| [Release notes](https://github.com/astroneer-cluster/astroneeer-cluster/releases) (Korean) | Changes and upgrade steps for each version |

## Contributing and license

Report problems in the [issue tracker](https://github.com/astroneer-cluster/astroneeer-cluster/issues). See [Contributing](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/CONTRIBUTING.md) for local checks and review steps. This repository uses the [MIT license](LICENSE).
