# astroneeer-cluster

Install the [astroctl CLI](cli/README.md) on Node.js 22.14 or newer. The npm package includes the K3s configuration for the same version.

~~~sh
npm install -g @mirolab/astroctl
astroctl init
astroctl cluster explain
astroctl cluster install
~~~

Installation stages local files under ~/.astroneer/cluster and preserves existing settings. Choose an explicit context for live operations. See the [Korean guide](docs/astroctl.ko.md), [CLI contract](cli/docs/SPEC.md) and [Actions release procedure](cli/docs/release.md).

| Document | Contents |
| --- | --- |
| [astroctl 운영 가이드](docs/astroctl.ko.md) | K3s 설치 후 점검, 네임스페이스와 포트, API 인증, 서버 운영 및 장애 진단 |
| [Integrated PRD](docs/PRD.md) | Operational goals, service scope, and release criteria |
| [Integrated SPEC](docs/SPEC.md) | Inter-service APIs, authentication, UDP routing, and PVC contracts |
| [Compose installation guide](docs/dedicated-server.md) | Shared game builds, per-server projects, migration, backups and rollback under `~/.astroneer` |
| [K3s Architecture Diagram](docs/astroneer-k3s-architecture.html) | Single-node and multi-node layouts |
| [Multi-Node Operations Design](docs/kubernetes-multinode.md) | Volume migration and node failure recovery |
| [Development Plan](docs/astro-router-development-plan.md) | Rust service implementation order and validation |
| [K3s Deployment Configuration](deploy/k3s/README.md) | Manifests and single-node and multi-node overlays |
| [K3s Operations Scripts](scripts/k3s/README.md) | Installation helpers, read-only checks and isolated test exercises |
| [Development Guidelines](AGENTS.md) | Work scope and verification criteria for this repository |

## Workspace and Repository Boundaries

The [orchestrator](https://github.com/astroneer-cluster/orchestrator) workspace checks out this repository alongside [`astro-checker/`](https://github.com/astroneer-cluster/astro-checker), [`astro-api/`](https://github.com/astroneer-cluster/astro-api), and [`astro-router/`](https://github.com/astroneer-cluster/astro-router). Each crate keeps its requirements and implementation contract in `docs/PRD.md` and `docs/SPEC.md`. The existing Compose templates are in the workspace's `servers/_template/` directory.

This repository owns the CLI, packaged templates, [management contract](docs/SPEC.md#shared-management-contract) and K3s exercises. Use the [issue tracker](https://github.com/astroneer-cluster/astroneeer-cluster/issues) for changes to any of these.

## Current Deployment Scope

The base overlays supply `astro-router` and `astro-servers` namespaces and two stopped game workloads. Add [HTTPS management](deploy/k3s/README.md#https-management) for API discovery and reads. Choose the [single-controller lifecycle](deploy/k3s/README.md#single-controller-lifecycle) profile for game starts and stops. [UDP relay](deploy/k3s/base/relay/README.md) and [dynamic provisioning](docs/provisioning.md) have separate prerequisites. Render the base overlays locally to inspect storage and access controls.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
```

## Contributing and license

See [Contributing](CONTRIBUTING.md) for local checks and review steps. This repository uses the [MIT license](LICENSE).
