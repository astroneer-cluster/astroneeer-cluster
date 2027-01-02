# Development documents

These documents are for developing and testing Astroneer Cluster. If you want to install or run servers, read the [user manual](../manual/README.md) in English, Korean or Japanese.

## Requirements and contracts

| Document | Contents |
| --- | --- |
| [PRD](PRD.md) | Requirements, acceptance criteria and their status |
| [SPEC](SPEC.md) | Contracts between the services: API, authentication, lifecycle, storage, provisioning |
| [astroctl SPEC](cli/SPEC.md) | Behavior of the CLI |

Each service has its own SPEC: [astro-api](https://github.com/astroneer-cluster/astro-api/blob/main/docs/SPEC.md), [astro-router](https://github.com/astroneer-cluster/astro-router/blob/main/docs/SPEC.md), [astro-checker](https://github.com/astroneer-cluster/astro-checker/blob/main/docs/SPEC.md), [astro-game-server](https://github.com/astroneer-cluster/astro-game-server/blob/main/docs/SPEC.md), [astro-wine](https://github.com/astroneer-cluster/astro-wine/blob/main/docs/SPEC.md).

## Design

| Document | Contents |
| --- | --- |
| [Server addresses](design/server-addresses.md) | Why each server needs its own address or port, and why a connection does not start a server |
| [Endpoint reservations v2](design/playit-endpoint-v2.md) | Data format of the reserved Playit and Direct endpoints |
| [Multi-node Kubernetes](design/kubernetes-multinode.md) | Target design for several nodes and the tests it has to pass |

## Guides

| Document | Contents |
| --- | --- |
| [K3s deployment templates](../deploy/k3s/README.md) | Overlays, Secrets, certificates and storage |
| [Managed Kubernetes deployment guides](../deploy/README.md) | GKE Autopilot and EKS Fargate storage, access and migration |
| [K3s scripts](../scripts/k3s/README.md) | Installer, uninstaller and tools for test clusters |
| [Static Playit site by hand](guides/static-playit-site.md) | One server behind one Playit tunnel |
| [Create servers through the API](guides/provisioning.md) | Dynamic provisioning, off by default |
| [Docker Compose](guides/dedicated-server.md) | A server without Kubernetes |
| [WSL single node](guides/wsl-single-node.ko.md) and [multi-node](guides/wsl-multi-node.ko.md) (Korean) | The steps of the installer, done by hand |

## Verification

| Document | Contents |
| --- | --- |
| [Provisioning](verification/provisioning-verification.md) | Test procedure and results for dynamic provisioning |
| [Two live worlds](verification/live-worlds.md) | Evidence from two running worlds on a test cluster |
| [ARM64 K3s on OrbStack](verification/arm64-orbstack.md) | Installer cycle, failure of the pinned game image and a Steam join with a local Wine 11.19 build |

## Contributing and releases

- [Contributing](../CONTRIBUTING.md) and the [development guidelines](../AGENTS.md)
- [CLI overview](../cli/README.md) and [publishing astroctl](cli/release.md)
- [Release notes](../cli/releases) (Korean)

## Moved documents

These files only point to a new place, because released versions link to them. `ubuntu-setup.ko.md` has to stay, since the installers up to 0.10.0 and older release notes name it. The others can go once the next astroctl release is out, which no longer links to them from its npm page, and no other repository links to them: `astroctl.ko.md`, `dedicated-server.md`, `kubernetes-multinode.md`, `playit-endpoint-v2.md`, `wsl-single-node.ko.md`, `wsl-multi-node.ko.md`.
