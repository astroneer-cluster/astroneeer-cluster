# Contributing to astroctl

This repository contains the TypeScript command-line client for Astroneer management and K3s operations.

## Propose a change

Agree on the expected behavior and acceptance criteria, then open or update an [astroctl issue](https://github.com/astroneer-cluster/astroneeer-cluster/issues). For a bug, include the CLI and Node.js versions, a sanitized command, the exit status and the expected and actual output. Coordinate API or deployment changes through an [orchestrator issue](https://github.com/astroneer-cluster/orchestrator/issues) and update the affected specifications first.

Create a short-lived branch from current `main`. Keep each change focused. Start behavior changes with a failing test and update the operator guide when commands or output change.

## Verify locally

For documentation changes, check links and examples. For CLI changes on a checkout containing `package.json` and `package-lock.json`, use Node.js 22.14 or newer with npm. Make sure `openssl` is on your PATH so the HTTPS tests can create a temporary certificate. Run these commands from the repository root.

```sh
npm ci
npm test
npm pack --ignore-scripts
npm run smoke
```

The tests build the CLI. The smoke check installs the tarball in a temporary directory. For packaging changes, inspect the file list and confirm that the archive includes `LICENSE`. Use a temporary home, synthetic tokens and a test HTTPS endpoint. For cluster checks, select an isolated Kubernetes context and use disposable volumes. Keep credentials, kubeconfigs, site manifests and world data out of logs, commits and packages.

## Submit a pull request

Target `main`, link the issue and describe changes to commands, help text, exit codes or JSON output. Report local tests, packaged CLI checks and any cluster exercises separately. Request independent review. Merge once blocking feedback is resolved and required checks pass. Package publication is a separate release step.

Submit only work you can share under the [MIT license](LICENSE). Preserve third-party notices.
