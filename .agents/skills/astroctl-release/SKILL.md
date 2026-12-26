---
name: astroctl-release
description: Prepare or resume a new @mirolab/astroctl npm release through GitHub Actions, write Korean release notes, and publish the matching GitHub Release. Use for astroctl version bumps, 릴리스, 릴리즈, npm 배포 and release-note requests in astroneeer-cluster.
---

# Release astroctl

Work in the checkout whose origin is `astroneer-cluster/astroneeer-cluster` (three e’s). From the orchestrator enter `astroneeer-cluster/`. Read root and CLI AGENTS.md, docs/cli/release.md and .github/workflows/release.yml. Use explicit `-R astroneer-cluster/astroneeer-cluster` for GitHub commands. The old astroctl repository no longer exists. Its history is in this repository.

A full release request covers npm and GitHub Release notes. Respect narrower requests. For a draft, question or rehearsal, keep all remote operations read-only. For notes only, do not dispatch npm. Never deploy a cluster, publish locally, print credentials or change a secret. Confirm the current request authorizes each mutation before executing it.

## Select the version and changes

1. Check status and origin, fetch main and tags, and inspect release runs, `npm view @mirolab/astroctl dist-tags versions --json`, relevant merged PRs and `astroctl-v*` tags. Distinguish a genuine registry 404 from connection and authorization errors. Look for an in-progress or partially released version before bumping. Return existing links only after both npm and the matching GitHub Release are verified. If only npm succeeded, recover verification and notes using the original publication.
2. Honor a specified stable X.Y.Z. Otherwise use a new reviewed package version if available. For a new bump with no explicit target, choose a patch for compatible fixes, minor for features, and identify compatibility breaks and migration requirements before finalizing the version. Keep package.json, the root and package entries of package-lock.json and `ASTROCTL_VERSION` in scripts/k3s/ubuntu-setup.sh aligned. Update the version in the documents listed in docs/cli/release.md too. When a service or game image changes, update its digest in ubuntu-setup.sh, in docs/guides/wsl-single-node.ko.md and in manual/*/operate.md. Use `npm version VERSION --no-git-tag-version --ignore-scripts` only in a clean release branch when a bump is needed.
3. Follow the project issue, board, short branch, review and CI process. Write `cli/releases/VERSION.md` in Korean unless asked otherwise. Compare the previous release with the intended commit. Use observable operator changes, tested commands, prerequisites, migration and rollback cautions, and limits of verification. Include links to relevant PRs, the exact npm version and the `curl … | bash` command for the attached Ubuntu installer at `releases/download/astroctl-vVERSION/ubuntu-setup.sh`. Exclude private locations, credentials, raw logs and unverified claims.
4. From the repository root run `npm ci --ignore-scripts`, `npm test`, `npm pack --ignore-scripts` and `npm run smoke`. Inspect packaged paths against cli/assets.json. Check Kustomize renders when templates change. Ensure the reviewed main commit includes the version and notes. Wait for applicable CI before publishing.

## Publish or recover

Use release.yml on main as the sole npm publisher. Before dispatch check for the exact npm version and a matching active Actions run. Recheck main SHA and the package version. If publication is needed and authorized, replace VERSION and run once.

```sh
gh workflow run release.yml -R astroneer-cluster/astroneeer-cluster --ref main -f version=VERSION
```

Capture the run ID. Confirm the workflow, branch, event and head SHA with `gh run view`. Wait for the pack, publish and verification results. If credentials are missing, request registration of NPM_TOKEN in the target repository’s Actions settings without receiving the value. For failed or ambiguous uploads inspect job logs and npm first. Do not repeat an accepted upload. When the original artifact exists, verify a previous upload without publishing.

```sh
gh workflow run release.yml -R astroneer-cluster/astroneeer-cluster --ref main -f version=VERSION -f verify_run_id=ORIGINAL_RUN_ID
```

Use the **original publish run** SHA for the release, even when the verification job runs on a newer commit. Require the matching archive digest, registry version and installed command. A registry delay can last several minutes. If integrity or source identity differs, stop publication and report the mismatch. If the original run failed before any upload, resolve the cause and resume only the necessary jobs. Never reissue a released version.

## Publish the notes

Check `gh release view astroctl-vVERSION` and the remote tag target. Reuse a matching release. Stop on a tag pointing elsewhere. Read the reviewed notes, the Ubuntu installer and the uninstaller at the exact published SHA in a clean checkout. When authorized, create the GitHub Release for that SHA with the reviewed notes and attach both scripts, substituting the version and commit. README and the manual download them from `releases/latest/download/`, so a release without an attachment breaks the documented installation or removal.

```sh
gh release create astroctl-vVERSION -R astroneer-cluster/astroneeer-cluster --target FULL_PUBLISH_SHA --title "astroctl vVERSION" --notes-file cli/releases/VERSION.md scripts/k3s/ubuntu-setup.sh scripts/k3s/ubuntu-uninstall.sh
```

Download both attachments from the public address, compare them with the files at that SHA and run them through a pipe with `--help` only.

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | bash -s -- --help
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh | bash -s -- --help
```

If only these scripts need a fix after the release, merge it first and keep the astroctl version of the installer. Then replace the attachments with `gh release upload astroctl-vVERSION scripts/k3s/ubuntu-setup.sh scripts/k3s/ubuntu-uninstall.sh --clobber -R astroneer-cluster/astroneeer-cluster` and state in `cli/releases/VERSION.md` and the published notes that the attachments are newer than the tag.

Verify the tag resolves to the original SHA and the release has the intended notes. Link the workflow, npm package, GitHub Release and verification evidence in the tracking issue. Close accepted work and verify the board. Report the install command and any outstanding prerequisites or untested environments.
