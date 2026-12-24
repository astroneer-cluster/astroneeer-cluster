# astroneeer-cluster

Install the [astroctl CLI](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/README.md) on Node.js 22.14 or newer. The npm package includes the K3s configuration for the same version.

~~~sh
npm install -g @mirolab/astroctl
astroctl init
astroctl cluster explain
astroctl cluster install
~~~

Installation stages local files under ~/.astroneer/cluster and preserves existing settings. Choose an explicit context for live operations. See the [Korean guide](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/astroctl.ko.md), [CLI contract](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/docs/SPEC.md) and [Actions release procedure](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/docs/release.md).

| Document | Contents |
| --- | --- |
| [astroctl 운영 가이드](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/astroctl.ko.md) | K3s 설치 후 점검, 네임스페이스와 포트, API 인증, 서버 운영 및 장애 진단 |
| [Ubuntu 설치 매뉴얼](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md) | 스크립트 한 번으로 K3s, astroctl, Playit, 게임 서버 설치 |
| [WSL 싱글 노드 매뉴얼](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/wsl-single-node.ko.md) | WSL 2 Ubuntu 한 대에서 K3s 설치부터 Steam 접속까지 |
| [WSL 멀티 노드 매뉴얼](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/wsl-multi-node.ko.md) | 두 번째 배포판을 노드로 추가하고 노드마다 Playit 에이전트 배치 |
| [Integrated PRD](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/PRD.md) | Operational goals, service scope, and release criteria |
| [Integrated SPEC](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/SPEC.md) | Inter-service APIs, authentication, UDP routing, and PVC contracts |
| [Compose installation guide](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/dedicated-server.md) | Shared game builds, per-server projects, migration, backups and rollback under `~/.astroneer` |
| [K3s Architecture Diagram](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/astroneer-k3s-architecture.html) | Single-node and multi-node layouts |
| [Multi-Node Operations Design](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/kubernetes-multinode.md) | Volume migration and node failure recovery |
| [Development Plan](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/astro-router-development-plan.md) | Rust service implementation order and validation |
| [K3s Deployment Configuration](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md) | Manifests and single-node and multi-node overlays |
| [K3s Operations Scripts](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/scripts/k3s/README.md) | Installation helpers, read-only checks and isolated test exercises |
| [Development Guidelines](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/AGENTS.md) | Work scope and verification criteria for this repository |

## Workspace and Repository Boundaries

The [orchestrator](https://github.com/astroneer-cluster/orchestrator) workspace checks out this repository alongside [`astro-checker/`](https://github.com/astroneer-cluster/astro-checker), [`astro-api/`](https://github.com/astroneer-cluster/astro-api), and [`astro-router/`](https://github.com/astroneer-cluster/astro-router). Each crate keeps its requirements and implementation contract in `docs/PRD.md` and `docs/SPEC.md`. The existing Compose templates are in the workspace's `servers/_template/` directory.

This repository owns the CLI, packaged templates, [management contract](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/SPEC.md#shared-management-contract) and K3s exercises. Use the [issue tracker](https://github.com/astroneer-cluster/astroneeer-cluster/issues) for changes to any of these.

## Current Deployment Scope

The base overlays supply `astro-router` and `astro-servers` namespaces and two stopped game workloads. Add [HTTPS management](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md#https-management) for API discovery and reads. Choose the [single-controller lifecycle](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md#single-controller-lifecycle) profile for game starts and stops. [UDP relay](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/base/relay/README.md) and [dynamic provisioning](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/provisioning.md) have separate prerequisites. Render the base overlays locally to inspect storage and access controls.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
```

## Contributing and license

See [Contributing](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/CONTRIBUTING.md) for local checks and review steps. This repository uses the [MIT license](LICENSE).
