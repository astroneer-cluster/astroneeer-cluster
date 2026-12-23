# Contributing to astroneeer-cluster

This repository owns the [integrated requirements](docs/PRD.md), [service contracts](docs/SPEC.md), [K3s manifests](deploy/k3s/README.md) and [operations scripts](scripts/k3s/README.md).

## Plan the change

1. Agree on the expected behavior and acceptance criteria. For shared changes, update the integrated and affected service specifications together.
2. Open or update an [issue](https://github.com/astroneer-cluster/astroneeer-cluster/issues) with the scope, relevant specification and verification plan. Link cross-repository work to a parent [orchestrator issue](https://github.com/astroneer-cluster/orchestrator/issues). Follow the [project workflow](AGENTS.md#github-project-issue-management).
3. Create a short-lived branch from current `main`. Reproduce a bug with a failing test first. Keep shared resources in `deploy/k3s/base/` and environment differences in `deploy/k3s/overlays/`.

## Check locally

For documentation changes, check links and examples against the relevant contracts. For manifest or script changes, run the following offline checks from the repository root on Linux with Bash, kubectl, jq, OpenSSL 3+, Node.js 22.14+ and npm. Review [distribution requirements](cli/docs/release.md) for CLI and package changes.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
bash scripts/k3s/tests/test-rust-candidate.sh
npm ci --ignore-scripts
npm test
npm pack --ignore-scripts
npm run smoke
```

Before any live test, confirm the Kubernetes context points to an isolated test cluster with disposable volumes. Verify that each server retains its own PVC across restarts and that only one Pod can write to a world during failover. Keep kubeconfigs, tokens, RCON passwords, world saves and backups out of commits and reports.

## Submit a pull request

Target `main` and link the issue and specification. Describe the impact on each overlay. Report local renders, test results and actual deployments separately, including any checks you skipped. Request independent review, resolve blocking comments and wait for required checks before merging.

Submit only work you can share under the [MIT license](LICENSE). Preserve third-party notices.
