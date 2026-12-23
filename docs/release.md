# Publishing @mirolab/astroctl

Only [release.yml](../.github/workflows/release.yml) publishes. The workflow runs on GitHub-hosted runners from main. Changes to pull requests, merges and tags alone never publish a package.

1. Merge a reviewed version change and lockfile. Wait for both CLI checks. Read the exact package manifest and the tarball allowlist in [the smoke test](../tools/smoke.mjs). The only runtime files are compiled JavaScript, package metadata and public documentation.
2. For the first release, configure the repository Actions secret NPM_TOKEN with a short-lived npm credential scoped to publish under @mirolab. Keep credentials out of commands, source, logs and PRs. If trusted publishing is already configured, omit the secret.
3. Run **Publish astroctl** from main with the exact version. The build job checks package identity, runs tests, packs once, installs into an empty directory and checks the command. The publish job uses just that artifact. It compares registry integrity with the archive and installs the exact release.
4. After bootstrap, configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for organization astroneer-cluster, repository astroctl, workflow release.yml, no environment, direct publish allowed. Retire the bootstrap token and remove its secret. The repository is private, so automatic public provenance is unavailable.
5. Record the workflow, SHA, version and registry verification in the release issue. If publishing succeeded but a later check failed, inspect the registry version and integrity before considering another release. Never reuse a published version.
