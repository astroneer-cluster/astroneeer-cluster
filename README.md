# astroctl

Manage Astroneer game servers over HTTPS and inspect K3s with a separate Kubernetes identity. The CLI reports the actual context, namespace, protocol, Service target and storage settings. [한국어 운영 안내](docs/guide.ko.md)

## Get started

Use Node.js 22.14 or later. Install the published package with `npm install -g @mirolab/astroctl`. Before the first release, download the astroctl artifact from [CLI checks](https://github.com/astroneer-cluster/astroctl/actions/workflows/ci.yml), extract it and install the included tarball with `npm install -g ./mirolab-astroctl-0.1.0.tgz`.

```sh
astroctl init
astroctl cluster explain
astroctl --help
```

## Game operators

Use a trusted HTTPS origin running an astro-api image that supports GET /api/me. Supply a private file containing the bearer token, with permissions 0600 on POSIX. Use --ca for a private issuer. Login verifies the credential before storing only the URL and paths. Game commands require no Kubernetes access.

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
astroctl cluster install --source ./astroneeer-cluster
astroctl cluster deploy --context my-k3s --overlay single-node-lifecycle
```

The last two commands stage trusted manifests and preview initial deployment. Review the [deployment guide](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/astroctl.ko.md) before applying. Avoid reapplying a fresh overlay to active workloads. The advanced Playit site, reservation and certificate helpers require Python in the staged environment. CSI snapshots require a compatible driver and a maintenance window. Restore always targets a new recovery claim.

## Development

`npm ci`, `npm test`, `npm pack --ignore-scripts` and `npm run smoke` verify the source and an installed package. The HTTPS tests use OpenSSL. Only [GitHub Actions](https://github.com/astroneer-cluster/astroctl/blob/main/docs/release.md) publishes the package.

## Contributing and license

See the [contribution guide](https://github.com/astroneer-cluster/astroctl/blob/main/CONTRIBUTING.md) for issue reporting, local checks and pull requests. The original work in this repository is available under the [MIT license](LICENSE).
