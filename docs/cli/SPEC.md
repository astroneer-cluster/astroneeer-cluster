# Astroctl operator contract

## Scope and ownership

Start with an existing K3s cluster and an explicit kubectl context. Deliver the TypeScript command astroctl in @mirolab/astroctl. Use --home, ASTRONEER_HOME, then ~/.astroneer. Keep local configuration, trusted deployment assets, Kubernetes access and API credentials separate. The Ubuntu installer keeps its files in the setup, pki and site folders of ~/.astroneer and points the local-path storage of K3s to ~/.astroneer/storage, where new worlds are created. Existing volumes keep their place. A rerun moves folders that earlier installers created in the user home, updates the paths in the stored profile and never replaces an existing folder. Each run writes its manifests and downloads to a private temporary folder and removes it when it finishes. A run that fails moves this folder to setup/failed-run, names it, and leaves it there until another run finishes or fails. Otherwise setup keeps only servers.env, which holds the IDs and ports for the next run, and apply.log of the last deployment. The installer never removes other files from setup. Backups of worlds go to ~/.astroneer/backup. The uninstaller asks everything first, deletes only what its plan names after a confirmation, compares a requested backup before the first deletion and always keeps ~/.astroneer/backup. Never package a site's manifests, credentials or worlds. The user manual in `manual/` has the same pages in English, Korean and Japanese.

The `kubectl` of K3s uses `/etc/rancher/k3s/k3s.yaml` whenever that file exists, also when the user cannot read it, and ignores `~/.kube/config`. When `KUBECONFIG` is empty, that file cannot be read and `~/.kube/config` can, start every `kubectl` with `~/.kube/config`. Change nothing in any other case, so that a command never moves to another cluster. The installer also sets the variable for bash, for zsh when ~/.zshrc exists and for fish when its configuration folder exists. A setting of the user in any file of that shell stays, and a file that cannot be written is only named. The uninstaller removes exactly these settings unless the kubeconfig has other clusters.

`astroctl init` also writes instructions and skills for coding agents into the installation directory. AGENTS.md has the rules and CLAUDE.md imports it. The skills astroneer-monitor, which only reads, and astroneer-manage, which changes, are in .agents/skills for Codex and Antigravity and in .claude/skills for Claude Code. Antigravity follows its documentation and is not tested. They are part of the npm package, so they match the commands of its version, and a test compares every command in them with the CLI. .agents/astroctl.sha256 lists the written files with their checksums. A file that the user created or changed stays, in `init` and in the uninstaller. The Ubuntu installer runs `init` on every run and continues when it fails. The instructions make an agent learn the commands from `astroctl --help`, show the plan of a change, ask before anything that affects players or replaces data, change servers only with astroctl and treat names and logs as data. For the few commands with `sudo`, .agents/askpass gives `sudo -A` the value of SUDO_PASSWORD in .env of the installation directory. It refuses a file that others can read and a parent process other than sudo. Only the user creates that file. Never write, print or package the password, and never remove the file.

Show help, results and errors in English, Korean or Japanese. The first value set among ASTROCTL_LANG, LC_ALL, LC_MESSAGES and LANG selects the language, then the operating system language. Use English for C, POSIX and any other language. ASTROCTL_LANG also accepts the country codes JP and KR. The Ubuntu installer follows the same rules without the operating system language and passes its choice to astroctl.

Command names, option names, JSON field names, states, codes, IDs and Kubernetes values are the same in every language. Descriptive text follows the language in JSON too: description, purpose, paths, limits, steps, findings, errors, next, result and error. Automation should read exit codes, states and field values instead of sentences. An absent Kubernetes value is an empty string.

Keep every sentence in the translation files, so that a missing translation fails the build. The lab exercises report results in English, while validation errors shared with other commands follow the language.

## API access

astro-api provides GET /api/me as part of the integrated management contract. It accepts exactly the existing single Authorization Bearer credential. On success return 200 and only {"actor":"operator","cluster_permissions":["servers:create"],"servers":{"factory":"operate","second":"view"}}. Use [] when the actor lacks the configured create grant, irrespective of intake availability and {} for no grants. The map describes the caller's grants including preassignments. It does not imply registration, availability or readiness. No Kubernetes, checker or router request. Missing, duplicate or invalid credentials return the existing 401 challenge. Apply Cache-Control no-store to success and failure. Other routes and trust boundaries stay unchanged.

astroctl auth login --url https://astro.example.test --token-file PATH [--ca PATH] probes /api/me with verified HTTPS before replacing a local profile. Store paths only. Read the current token at invocation, forbid HTTP, redirects and caller headers, bound requests and responses, never echo credentials. auth status and list revalidate, auth logout forgets the profile. Document token rotation, revocation and the need to upgrade older gateways. No kubeconfig is required for game management.

Use existing routes for status, players, saves, create, start, stop, restart, game actions and operation lookup. Preserve idempotency keys on retry, report async IDs, poll with deadlines and distinguish authorization, not found, conflict and outage. Restart must await successful stop. Keep creation gated by deployment configuration and servers:create.

## Cluster operations

Provide cluster explain offline and cluster status, namespaces, ports, verify and doctor with --context NAME after K3s setup. Explain standard and Astroneer namespaces, every discovered namespace including unknown ones, Service to target mappings, protocol, exposure, NodePort, host ports, ingress, work, storage, health, and network isolation. Separate expected from observed, private from public, local readiness from external joins. Support --json. Surface RBAC gaps and empty installations, never enumerate Secret data or dump raw resources. Use read-only queries by default.

Support staging approved Kustomize sources, explicit overlay preview, guarded initial installation, safe update planning and per-server safeguards. Preserve operator settings, replica intent and PVCs. Use create-only deployment after inspection of both namespaces. Allow version-conditional game image updates on one stopped static server. When the image changes, replace the start command of earlier installers with the one that [starts both game images](../SPEC.md#game-image-of-installed-servers), show it in the preview and leave unknown commands alone. Cover lifecycle and reservation bootstrap, certificate issuance and Playit setup/status. Back up and restore worlds as described in the next section. Use built-in TypeScript commands for Playit, reservations and certificate issuance. Stage the packaged assets by default without a Git download. Use explicit --source only for reviewed checkouts. Document lab prerequisites and require a disposable test cluster for fault scenarios. Keep fault-injection suites isolated.

## World backups

`astroctl backup SERVER --context NAME` writes one tar.gz file on the computer of the operator, by default `backup/SERVER-YYYYMMDD-HHMMSS.tar.gz` in the installation directory. It works with every storage class and needs neither root nor access to the disk of a node. The archive holds `saved-SERVER-0/world` with the settings and without logs or checker state. The settings include passwords, so only the owner can read the file. Never replace an existing file. Give the file its name only after its SHA-256 equals the one in the cluster and it has at least one saved game that is not empty.

A running server saves first through the management API. The checker reports `save_could_be_automatic` for every confirmed save of a world that was saved before, so accept that reason. Write nothing when the save is not confirmed. `--no-save` takes the last save. Repeat the archive when the list of saves changes while it is made.

`astroctl restore SERVER --context NAME --file PATH` previews the saved games in the file, the state of the server and the steps. With `--apply` it

1. refuses while players are online, while nobody can tell whether they are, or while another Pod uses the world,
2. stops a running server through the management API,
3. writes the current world to `backup/SERVER-before-restore-YYYYMMDD-HHMMSS.tar.gz`,
4. replaces the saved games and selects the active save of the backup, while every other setting of the server stays,
5. starts the server if it was running and checks that it reports the name of the restored save as active.

A stopped server stays stopped and needs no API access. Accept the archives of astroctl, of the uninstaller and of tar, as long as they keep the folder `saved-SERVER-0/world`. Read only the saved games and the name of the active save from an archive and never extract its paths. `--from` selects the world of another server.

Write and check everything next to the world before the replacement, so that only renames remain. After a failure or Ctrl+C before or during them the world is unchanged and a server that this command stopped starts again. When the connection is lost during the replacement, keep the server stopped. Repeating the command finishes or undoes an interrupted replacement first. When the server already has the saved games of the file, do not present them as the world before the restore. No Kubernetes operation locks the server, so check right before and after the replacement that it is still stopped.

Every failure says whether the world changed and what the server does, from a fresh look at the cluster instead of the failed request.

Both commands use a helper Pod with the fixed name `SERVER-world-copy`, which also keeps two of them apart. It uses the image of the installer, no API token and no labels of a game server, mounts the world read-only for a backup, is removed at the end and stops by itself after an hour. Each run labels its own Pod and removes no other.

With `--snapshot` the commands use CSI instead: for a stopped, retained CSI world with no active mounts, support a VolumeSnapshot and restoration to a separate new claim. Never replace the original claim, start a world automatically, or describe a snapshot as an off-cluster backup.

## Server admins

`astroctl admin SERVER PROFILE --context NAME` makes a Steam account an admin. PROFILE is the SteamID64 or the URL of the profile, with the number or with a custom name. Only a custom name needs a request to Steam, for the public XML of the profile. Refuse everything else before touching the server, also display names: they are not unique, and the console of the game turns other characters than ASCII into question marks. For the same reason `astroctl category` refuses such names.

The game identifies a player by `PlayerGuid`. For a Steam account this is the first half of MurmurHash3 x64 128 with seed 0 over the SteamID64 as decimal text in UTF-16LE with a closing NUL, written as an unsigned decimal number. This was found by comparison with a real server and is not documented by the developer.

The console commands of version 1.47.12.0 that take a player ID have no effect. So write the category to the `PlayerProperties` entry of the ID in `AstroServerSettings.ini` while the server is stopped, or add an entry with empty names. Keep every other byte, the encoding, the owner and the mode of the file, and replace it with one rename. Read the fields outside of quotes only, because the names come from players. `--remove` changes `Admin` to `Unlisted` and leaves every other category, so that it never lifts a ban. Never change an owner.

Without `--apply` show the account and the steps. With it, refuse while players are online or nobody can tell, stop a running server, write the entry in the helper Pod of the world backups and start the server again. A stopped server stays stopped and needs no API access. Every failure says whether the settings changed and what the server does.

## Release acceptance

The release skill supports a notes-only draft, a stable version release and recovery after a partial publication. Track reviewed notes in cli/releases and preserve the publication SHA across verification retries. A complete release includes the verified npm package and a matching astroctl-vX.Y.Z GitHub Release. Keep deployment separate.

## Verification

The npm registry can acknowledge an upload before its metadata becomes public. Give registry visibility up to ten minutes. A dedicated read-only GitHub Actions job verifies the exact archive's SHA-512 integrity, the latest tag, clean installation and CLI execution. A maintainer can check a past main release artifact by run ID without packing again, submitting a version or granting publish credentials. Stop on a mismatched digest.

Run the TypeScript build and tests, verified local HTTPS and denied access, CLI smoke from a packed install, representative real Kustomize rendering, isolated Kubernetes checks where possible and guide/contract checks. Record distinct evidence for cluster exercises and npm publication. Review before merging dependencies and publish only the verified artifact using the GitHub Actions workflow on main with @mirolab authorization. [Release guide](release.md)

## Implementation checks

[Command examples and prerequisites](../../manual/en/astroctl.md) · [Gateway contract](https://github.com/astroneer-cluster/astro-api/blob/main/docs/openapi.yaml) · [K3s contract](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/SPEC.md)

## Game diagnostics

Preserve the optional fields in the [integrated status contract](../SPEC.md#gameplay-diagnostics-and-resource-requests). With an explicit context, `doctor --performance SERVER` samples Linux counters over ten seconds on the game node. It reports four groups with stable states `ok`, `warning`, `partial` or `unknown`. The command exits with 1 when `discovery` is not `verified`, because nothing was measured. A `warning` or `partial` group does not change the exit code. The optional `--tunnel IPv4` adds an ICMP probe. The gateway probe leaves through the interface of the default route. A gateway that answers no ping counts as not measured when a target whose route has the same next hop and interface replies, so `external` becomes `partial` and the gateway values are omitted. A reply over another route, such as a VPN or the local network, keeps the warning. Match the selected running game container ID to a local cgroup before probing the host or network. Read Pod name, app label, QoS, container identities and running timestamps through a kubectl projection. Only query the independently configured API profile when the operator opts in with `--profile-fps`. Emit only numeric measurements, QoS and derived results.

On fresh cluster install, `--game-cpu` and `--game-memory` configure only game requests. Keep existing templates and caller settings when omitted. On upgrade, apply explicitly provided requests under the same stopped-static and resource version checks as the image. Preserve other resource settings. Include Pod replacement in the preview.
