# ARM64 K3s on OrbStack

On 1 January 2027 the installer completed a two-world test on Apple Silicon. The pinned game image failed during Wine startup. A separate test using a local game image with Wine 11.19 reached a Steam join through a temporary UDP relay on the Mac. [Native acceptance #187](https://github.com/astroneer-cluster/astroneeer-cluster/issues/187) remains open.

## Environment

| Component | Tested version |
| --- | --- |
| Host | Apple Silicon Mac14,3 running macOS 27.2.1 |
| OrbStack guest | Ubuntu 24.04.5, `aarch64`, kernel `7.3.7-orbstack`, systemd |
| Single node | K3s `v1.35.5+k3s1` on ARM64, Node.js `v24.24.0` |
| Installer | [`1be450122904c518c6d57c3ec893c11cfd5a3443`](https://github.com/astroneer-cluster/astroneeer-cluster/blob/1be450122904c518c6d57c3ec893c11cfd5a3443/scripts/k3s/ubuntu-setup.sh#L39-L50) with the linked API, router, checker, game, Node.js and Playit image digests and the [Deno pin](https://github.com/astroneer-cluster/astroneeer-cluster/blob/1be450122904c518c6d57c3ec893c11cfd5a3443/deploy/k3s/base/game-pod.yaml#L44) |

## Installation and first game start

The [disposable host test](../../scripts/k3s/README.md#disposable-host-tests) installed `base` and `moon` with zero Playit agent replicas. Management access worked. Both PVC identities, certificate hashes and the server inventory matched after reinstalling. The run uninstalled K3s and deleted the guest. Neither game started during this test.

To reproduce the startup failure, install a fresh static world on the ARM64 guest with the installer above. Keep its default `astroneer-game-server:v0.1.0` image at `sha256:6b148b5ba838d0c57c3ab7271c7a13bf2c32765582de23b67582b4abec56ed1e` and start the world with astroctl. The observed sequence was a `wineboot` failure with `SIGILL`, a `kernel32.dll` error with status `c0000135` and a startup timeout.

## Direct UDP with a local build

A fresh K3s site used the server-only connection option without Playit. The API, router and checker retained the installer pins. The game used a diagnostic wrapper, the launcher's `start` command and `WineBootTimeout=180`. A standalone Docker run supplied verified Astroneer `1.47.12.0` dedicated server files from Steam. The game mounted these files read-only with a separate writable PVC at `Astro/Saved`.

| Component | Local test build |
| --- | --- |
| Game source | [`astro-game-server` commit `192bd04399ef2460fc18b2ccd475f423721ee893`](https://github.com/astroneer-cluster/astro-game-server/commit/192bd04399ef2460fc18b2ccd475f423721ee893) |
| Wine 11.19 and Box64 0.4.5 | `astro-wine@sha256:71e0103d4178f73a5b1d71d184dad5538fa4d6c19f6ff393e9bc11b40fb0713a` |
| Local ARM64 game manifest | `sha256:9f8908f3c6ba02fe92ba4a57ebe1c6671acb679ba6bacbb5c571fdcfb9b3a15b` |

- The first start took about one minute to reach readiness. PlayFab registration, checker readiness and management API access succeeded. The K3s relay exposed UDP host port `29779`.
- Probes from the Mac to the guest received 15 of 15 replies before the stop and 15 of 15 after restart. An astroctl stop took about 10 seconds. The game exit code was unobserved. Restart created a new Pod with the same PVC, PV and save file SHA-256.
- With router port forwarding and the temporary Mac relay, probes from the Mac to the public endpoint received 15 of 15 replies. The server recorded a Steam join and departure. The operator confirmed saving. The client's network location and a subsequent rejoin were unverified.

## Remaining acceptance checks

Repeat the [game image checks](../SPEC.md#game-image-of-installed-servers) with a released candidate and the standard startup path. The run changed several inputs together, so it cannot isolate the effect of the Wine upgrade. Track the runtime work in [astro-game-server #17](https://github.com/astroneer-cluster/astro-game-server/issues/17).

1. For direct UDP, verify an external Steam client, the advertised endpoint, original client address, reply path and both allowed and denied traffic under the managed ACL.
2. For Playit, use a separate world and PVC. Verify the advertised tunnel, private relay Service, absence of a direct host port and an external Steam join.
3. For each path, confirm exit code 0 within 120 seconds. Follow the [live world procedure](live-worlds.md#capture-each-step) to check settings and a recognizable saved change after restart, independent Pod replacement and rejoin. Reinstall with the live world's data and compare its PVC, endpoint and certificates before updating the [support matrix](https://github.com/astroneer-cluster/astroneeer-cluster/issues/188).
