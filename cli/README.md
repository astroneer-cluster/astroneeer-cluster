# astroctl

Manage Astroneer game servers over HTTPS and inspect K3s with a separate Kubernetes identity. The CLI reports the actual context, namespace, protocol, Service target and storage settings.

This page is a short overview for developers. The user manual explains every command: [English](../manual/en/astroctl.md) · [한국어](../manual/ko/astroctl.md) · [日本語](../manual/ja/astroctl.md)

## Get started

Use Node.js 22.14 or later. Install the published package with `npm install -g @mirolab/astroctl`. The archive contains the reviewed K3s templates.

```sh
astroctl init
astroctl cluster explain
astroctl --help
```

`astroctl init` also writes instructions and four skills for coding assistants into the installation directory. Start Claude Code, Codex or Antigravity there and ask for what you need, for example "add a game server" or "make this person an admin". The [manual for coding assistants](../manual/en/assistant.md) has the skills, examples and questions for each task. Their sources are in [cli/agent](agent).

Help, results and error messages follow your language in English, Korean or Japanese and default to English. To choose one, set `ASTROCTL_LANG` to `en`, `ko` or `ja`.

## Game operators

Use a trusted HTTPS origin running an astro-api image that supports GET /api/me. Supply a private file containing the bearer token, with permissions 0600 on POSIX. Use --ca for a private issuer. Login verifies the credential before storing only the URL and paths. Game commands require no Kubernetes access. An installation by the Ubuntu installer from version 0.13.0 also accepts the address of its computer, such as `https://192.168.0.10`, with the `ingress-ca.crt` of that installation.

```sh
astroctl auth login --url https://astro.example.test --token-file /secure/viewer --ca /secure/ingress-ca.crt
astroctl auth status
astroctl list
astroctl status factory
astroctl players factory --json
astroctl auth logout
```

The list shows configured grants, including preassigned IDs. Starting or stopping a server requires operate access and a lifecycle-enabled gateway. Use `astroctl start factory --key startup-1 --wait` to track completion. Keep the same key when retrying that request.

## Cluster administrators

Use kubectl and an explicit context on an existing K3s cluster. Inspection never requests Secrets. An incomplete inspection reports the available data and a nonzero exit code. Local readiness does not verify public connectivity.

```sh
astroctl doctor --context my-k3s
astroctl cluster namespaces --context my-k3s
astroctl cluster ports --context my-k3s
astroctl cluster status --context my-k3s --json
astroctl cluster install
astroctl cluster deploy --context my-k3s --overlay single-node-lifecycle
```

The last two commands stage trusted manifests and preview initial deployment. Review the [deployment templates](../deploy/k3s/README.md) before applying. Avoid reapplying a fresh overlay to active workloads. Playit, reservations and certificate management are built in. Issuance needs OpenSSL 3+.

```sh
astroctl admin factory https://steamcommunity.com/profiles/NUMBER --context my-k3s
astroctl backup factory --context my-k3s
astroctl restore factory --context my-k3s --file ~/.astroneer/backup/factory-20261225-150405.tar.gz
```

`admin` makes a Steam account an admin of the server, by the number or the URL of its profile. With `--apply` it stops the server, changes the settings and starts the server again. `--remove` takes the rights away. On a server with the whitelist on, that player can then no longer join.

`backup` saves a running server first and writes its world to a private `tar.gz` file in `~/.astroneer/backup`. `restore` shows its plan. With `--apply` it stops the server, backs up the current world, replaces the saved games and starts the server again. With `--snapshot` both commands use CSI snapshots, which require a compatible driver and a maintenance window, and the restore targets a new recovery claim.

`cluster upgrade` replaces the game image of one stopped server and shows the previous image, so that you can go back. `doctor --performance SERVER` samples the game node for ten seconds and changes nothing.

## Development

`npm ci`, `npm test`, `npm pack --ignore-scripts` and `npm run smoke` verify the source and an installed package. The HTTPS tests use OpenSSL. Only [GitHub Actions](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/cli/release.md) publishes the package.

## Contributing and license

See the [contribution guide](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/CONTRIBUTING.md) for issue reporting, local checks and pull requests. The original work in this repository is available under the [MIT license](../LICENSE).
