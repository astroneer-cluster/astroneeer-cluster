# astroneeer-cluster

Integrated documentation and K3s deployment configuration for the Astroneer server operations system.

| Document | Contents |
| --- | --- |
| [Integrated PRD](docs/PRD.md) | Operational goals, service scope, and release criteria |
| [Integrated SPEC](docs/SPEC.md) | Inter-service APIs, authentication, UDP routing, and PVC contracts |
| [Compose installation guide](docs/dedicated-server.md) | Shared game builds, per-server projects, migration, backups and rollback under `~/.astroneer` |
| [K3s Architecture Diagram](docs/astroneer-k3s-architecture.html) | Single-node and multi-node layouts |
| [Multi-Node Operations Design](docs/kubernetes-multinode.md) | Volume migration and node failure recovery |
| [Development Plan](docs/astro-router-development-plan.md) | Rust service implementation order and validation |
| [K3s Deployment Configuration](deploy/k3s/README.md) | Manifests and single-node and multi-node overlays |
| [K3s Operations Script Plan](scripts/k3s/README.md) | Deployment, verification, backup, and restoration |
| [Development Guidelines](AGENTS.md) | Work scope and verification criteria for this repository |

## Workspace and Repository Boundaries

The [orchestrator](https://github.com/astroneer-cluster/orchestrator) workspace checks out this repository alongside [`astro-checker/`](https://github.com/astroneer-cluster/astro-checker), [`astro-api/`](https://github.com/astroneer-cluster/astro-api), and [`astro-router/`](https://github.com/astroneer-cluster/astro-router). Each crate keeps its requirements and implementation contract in `docs/PRD.md` and `docs/SPEC.md`. The existing Compose templates are in the workspace's `servers/_template/` directory.

The planned Git monorepo layout preserves the paths of the three Rust crates and `astroneeer-cluster/`, with the same ownership boundaries for service-specific and integrated documentation.

## Current Deployment Scope

`astro-checker` runs with the existing Compose configuration. `astro-api` and `astro-router` are Rust project scaffolds. The K3s manifests provide the `astro-router` and `astro-servers` namespaces. Render both overlays locally to inspect the configuration.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
```
