# Publishing @mirolab/astroctl

Only [release.yml](../../.github/workflows/release.yml) publishes. The workflow runs on GitHub-hosted runners from main. Changes to pull requests, merges and tags alone never publish a package.

1. Merge a reviewed version change and lockfile. Wait for both CLI checks. Read the exact package manifest and the tarball allowlist in [the smoke test](../../cli/tools/smoke.mjs). The archive contains compiled JavaScript, the [approved K3s assets](../../cli/assets.json), the files for coding assistants and the [user manual](../../manual/README.md). Exclude local settings, deployment credentials and saved data.
2. Publishing uses the repository Actions secret NPM_TOKEN, a short-lived npm credential scoped to publish under @mirolab, until npm trusted publishing is configured. Keep credentials out of commands, source, logs and PRs.
3. Run **Publish astroctl** from main with the exact version. Leave `verify_run_id` empty for a new publication. The build job checks package identity, runs tests, packs once, installs into an empty directory and checks the command. The publish job uses just that artifact. A separate job with read permissions checks the latest tag, compares the metadata and downloaded tarball with the original SHA-512 digest, installs the exact version and exercises the command.
4. To replace the token, configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for organization astroneer-cluster, repository astroneeer-cluster, workflow release.yml, no environment, direct publish allowed. Then revoke the token and remove its secret. The repository is public, so npm adds provenance automatically once trusted publishing replaces the token.
5. Record the workflow, SHA, version and registry verification in the release issue. If publishing succeeded but a later check failed, inspect the registry version and integrity before considering another release. Never reuse a published version.

## Files that carry the version

- `package.json`, `package-lock.json` and `ASTROCTL_VERSION` in `scripts/k3s/ubuntu-setup.sh`
- `manual/{en,ko,ja}/README.md` and `manual/{en,ko,ja}/install.md`, where the version, its test limits and the example of a fixed download address appear
- `docs/guides/wsl-single-node.ko.md` and this page

## Release notes and recovery

Use [the release skill](../../.agents/skills/astroctl-release/SKILL.md) from the unified checkout. Include the Korean operator notes under `cli/releases/X.Y.Z.md` in the reviewed version PR. See [0.11.1](../../cli/releases/0.11.1.md) for the current release, [0.11.0](../../cli/releases/0.11.0.md) for the previous release and [0.2.0](../../cli/releases/0.2.0.md) for the first unified release.

Once verification passes, publish the reviewed notes as a GitHub Release tagged `astroctl-vX.Y.Z` at the original publishing workflow’s full head SHA. Attach [`scripts/k3s/ubuntu-setup.sh`](../../scripts/k3s/ubuntu-setup.sh) and [`scripts/k3s/ubuntu-uninstall.sh`](../../scripts/k3s/ubuntu-uninstall.sh), which README and the manual download from the latest release. A later verification-only run can target newer main. Verify both destinations before closing the tracking issue. Preserve existing tags, and resume incomplete notes or verification without uploading the package again.

## Delayed registry visibility

npm may accept a package before the public metadata and archive are available. Verification waits up to ten minutes. If the verify job alone fails, rerun that job. For a previous run where publishing and installation were combined, dispatch **Publish astroctl** with the same version and the original numeric `verify_run_id`. Both pack and publish are skipped. Verification requires the original release artifact. A placeholder tag alone does not establish that a maintainer must approve the upload.
