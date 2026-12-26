# Astroctl development

Use the [operator contract](../docs/cli/SPEC.md), [user manual](../manual/en/astroctl.md) and the owning issue in astroneer-cluster/astroneeer-cluster. Coordinate gateway or K3s contract changes through astroneer-cluster/orchestrator and the owning service. Follow the workspace issue, project, short-lived branch, independent review and integration workflow.

Use Node.js 22.14+ with npm and OpenSSL. Start with a failing behavior test. Run `npm ci`, `npm test`, `npm pack --ignore-scripts` and `npm run smoke` from the repository root. CI checks a clean install on Linux. Keep test fixtures disposable, avoid printing token values or raw Kubernetes objects and never run mutation tests against a shared context.

Keep CLI parsing separate from the HTTPS and kubectl adapters. Use argument vectors, validate identifiers and enforce bounded requests. API commands use the configured HTTPS origin. Live Kubernetes operations always require an explicit context. Protect active workloads and retained claims. Keep site overrides, kubeconfigs, credentials and generated worlds out of the npm package.

When a command, option or message changes, update the [manual](../manual/README.md) in English, Korean and Japanese in the same pull request.

Only the reviewed GitHub Actions release workflow on main publishes the verified tarball. Follow [release instructions](../docs/cli/release.md).
