# ARM64 K3s on OrbStack

On 1 January 2027 the installer completed a two-world test on Apple Silicon. The image pinned in that test, v0.1.0, failed during Wine startup. A player joined through a temporary Mac UDP relay with a local Wine 11.19 build, then confirmed a saved structure after restarting and rejoining on 2 January. The operator [closed #187](https://github.com/astroneer-cluster/astroneeer-cluster/issues/187#issuecomment-8292954923) on that evidence and a report of earlier Playit use.

## Installer versions and test scope

| Configuration | Evidence and limits |
| --- | --- |
| [Released installer 0.17.0](https://github.com/astroneer-cluster/astroneeer-cluster/blob/1fc130295925ae67690e94f6d1f168ac3d0f1a02/scripts/k3s/ubuntu-setup.sh#L1467) | Requires x86_64. See the [0.17.0 manual](https://github.com/astroneer-cluster/astroneeer-cluster/blob/1fc130295925ae67690e94f6d1f168ac3d0f1a02/manual/en/install.md#supported-environments) for Ubuntu and WSL 2. |
| [Reviewed installer 6da3dae](https://github.com/astroneer-cluster/astroneeer-cluster/blob/6da3dae3a2adfd17d0353b077afc5be2923a3fca/scripts/k3s/ubuntu-setup.sh#L39-L50) | The setup script matches the tested revision below. One native ARM64 Ubuntu 24.04 guest with systemd and static worlds on `local-path` passed installation, reinstall and removal. The pinned v0.1.0 game failed to start. |
| ARM64 K3s with Wine 11.19 | The trial used prepared game files, a local image, a custom startup command and a temporary relay. External client location, source preservation and managed ACLs were unverified. |
| ARM64 Playit | The operator reported prior success without identifying the environment, image or tunnel. The Mac installation kept the synthetic agent at zero replicas. There is no ARM64 tunnel or Steam acceptance result. |
| Wine 11.23 main-branch image | Standalone checks passed with a prepared build. The v0.1.1 tag has a separate image index. |
| Installer 0.18.0 | A fresh installation with the locally packed CLI selected [game v0.1.1](https://github.com/astroneer-cluster/astro-game-server/releases/tag/v0.1.1) for a stopped static server. A separate site tested the running image after an explicit upgrade. |

The ARM64 trial excludes bare metal, WSL, additional or mixed-architecture nodes, other storage classes and [API-created worlds](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49). The [installer contract](../SPEC.md#ubuntu-installer-architecture) lists prerequisites.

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
- With router port forwarding and the temporary Mac relay, probes from the Mac to the public endpoint received 15 of 15 replies. The server recorded a Steam join and departure. The operator confirmed saving.

### Rejoin and recovery on 2 January

In the [follow-up test](https://github.com/astroneer-cluster/astroneeer-cluster/issues/187#issuecomment-8292918246) a player built a structure and left. The save request returned `save_could_be_automatic`. The active `SAVE_1` file changed and `astroctl stop --wait` completed. After restart a new Pod reached readiness with the same PVC and PV. The final save SHA-256 matched across the restart. The Mac received 15 of 15 replies from the public endpoint. The server recorded a rejoin and the operator confirmed that the structure was still present.

## Standalone Wine 11.23 checks

The [published game image](https://github.com/astroneer-cluster/astro-game-server/actions/runs/53153670008) from [1242ddc](https://github.com/astroneer-cluster/astro-game-server/commit/1242ddc8958a312d7d743eff92682c02b3623cdc) has index digest `sha256:f8ab34c5acc546c53e35685d368aaccc5142de202252b92c4a904fc63be851af`. The [standalone checks](https://github.com/astroneer-cluster/astro-game-server/issues/17#issuecomment-8283585701) used prepared game files in Docker on ARM64 and the extracted launcher with Wine on x86_64 WSL. Both reached PlayFab registration and readiness, received 15 of 15 local UDP replies per start and exited with code 0. Neither check ran on K3s.

## Game v0.1.1 on K3s, 2 January 2027

Two fresh ARM64 guests ran without Playit. Both selected the [release image index](https://github.com/astroneer-cluster/astro-game-server/actions/runs/53218559896) `sha256:55a59f443cb8d54662f521f878364bf7031758b1a105d8dc1e06caeed7fe1144` with Wine 11.23. Neither trial included a Steam player or an external network probe.

**Explicit upgrade.** On Ubuntu 24.04 with systemd, K3s `v1.35.5+k3s1` reported Ready and Node.js reported `arm64`. The [b08f3b5 installer](https://github.com/astroneer-cluster/astroneeer-cluster/blob/b08f3b55cd64c3c737c38e8ffcf2297e5e5ae0a7/scripts/k3s/ubuntu-setup.sh) and npm astroctl 0.17.0 created one stopped static server on `local-path`. After an explicit upgrade to the release image, the default launcher downloaded game 1.47.12.0 from Steam. The server registered with PlayFab, the checker reported ready, RCON and UDP were bound and the Mac received 15 of 15 UDP replies from the guest. An astroctl stop succeeded. Restart created a different Pod with the same bound PVC UID and save SHA-256. The server registered with PlayFab again, reached readiness and returned another 15 of 15 UDP replies to the Mac.

**Fresh 0.18.0 installation.** On a second guest, npm installed the locally packed 0.18.0 CLI from a prefilled cache in offline mode. The matching installer ran with `--yes --no-start`. The node was Ready, API login succeeded, the PVC was Bound and the StatefulSet selected the v0.1.1 digest at zero replicas. This verified default selection without starting the game.

| Validation artifact | SHA-256 |
| --- | --- |
| Candidate installer | `7f21fc56eec53a8c46575ad231cba1bfad6b78355797f99a4ad6a16636d185b4` |
| Local validation tarball before final manual edits | `952e5e83c29443451246983546e605aaa13c54d746119f3e316364158b72eca5` |

The npm publication workflow builds its own release artifact. Verify that archive against its workflow digest.

## Remaining acceptance checks

Complete the [game image checks](../SPEC.md#game-image-of-installed-servers) with the released image and the standard startup path. The original Wine 11.19 trial changed several inputs together, so it cannot isolate the effect of the Wine upgrade. Track the runtime work in [astro-game-server #17](https://github.com/astroneer-cluster/astro-game-server/issues/17).

1. For direct UDP, verify an external Steam client, the advertised endpoint, original client address, reply path and both allowed and denied traffic under the managed ACL.
2. For Playit, use a separate world and PVC. Verify the advertised tunnel, private relay Service, absence of a direct host port and an external Steam join.
3. For each path, confirm exit code 0 within 120 seconds. Follow the [live world procedure](live-worlds.md#capture-each-step) to check settings and a recognizable saved change after restart, independent Pod replacement and rejoin. Reinstall with the live world's data and compare its PVC, endpoint and certificates before updating the [support matrix](https://github.com/astroneer-cluster/astroneeer-cluster/issues/188).
