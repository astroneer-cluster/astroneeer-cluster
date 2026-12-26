# Contributing to astroneeer-cluster

This repository owns the [integrated requirements](docs/PRD.md), [service contracts](docs/SPEC.md), [K3s manifests](deploy/k3s/README.md), the [Ubuntu installer and other scripts](scripts/k3s/README.md), the [astroctl CLI](cli/README.md) and the [user manual](manual/README.md). The [document list](docs/README.md) shows the rest.

## Report a problem

Open an [issue](https://github.com/astroneer-cluster/astroneeer-cluster/issues). For a bug, include the versions of astroctl and Node.js, the command without private values, the message and the exit status. Remove tokens, passwords, keys, addresses and player names.

## Plan the change

1. Agree on the expected behavior and acceptance criteria. For shared changes, update the integrated and affected service specifications together.
2. Open or update an [issue](https://github.com/astroneer-cluster/astroneeer-cluster/issues) with the scope, relevant specification and verification plan. Maintainers link cross-repository work to a parent issue. Follow the [project workflow](AGENTS.md#github-project-issue-management).
3. Create a short-lived branch from current `main`. Reproduce a bug with a failing test first. Keep shared resources in `deploy/k3s/base/` and environment differences in `deploy/k3s/overlays/`.

## Check locally

For documentation changes, check links and examples against the relevant contracts. Change the user manual in English, Korean and Japanese together. If you can write only one of them, say so in the pull request. For manifest or script changes, run the following offline checks from the repository root on Linux with Bash, kubectl, jq, OpenSSL 3+, Node.js 22.14+ and npm. Review [distribution requirements](docs/cli/release.md) for CLI and package changes.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
bash scripts/k3s/tests/test-rust-candidate.sh
shellcheck -S warning scripts/k3s/*.sh scripts/k3s/tests/test-ubuntu-*.sh
bash scripts/k3s/tests/test-ubuntu-setup.sh
bash scripts/k3s/tests/test-ubuntu-uninstall.sh
npm ci --ignore-scripts
npm test
npm pack --ignore-scripts
npm run smoke
```

Before any live test, confirm the Kubernetes context points to an isolated test cluster with disposable volumes. Verify that each server retains its own PVC across restarts and that only one Pod can write to a world during failover. Keep kubeconfigs, tokens, RCON passwords, world saves and backups out of commits and reports.

## Submit a pull request

Target `main` and link the issue and specification. Describe the impact on each overlay. Report local renders, test results and actual deployments separately, including any checks you skipped. Request independent review, resolve blocking comments and wait for required checks before merging.

Submit only work you can share under the [MIT license](LICENSE). Preserve third-party notices.
