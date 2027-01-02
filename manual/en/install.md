# Installation

English · [한국어](../ko/install.md) · [日本語](../ja/install.md)

One command on Ubuntu installs K3s, astroctl and your ASTRONEER servers, with or without Playit tunnels. Prepare [step 1](#1-prepare-ubuntu) and [step 2](#2-set-up-playit) first, then run the command in [step 3](#3-install). The installer asks for the server names and everything else it needs.

## Supported environments

The table covers the installer released with astroctl 0.19.0. The first four rows are for x86_64.

| Environment | One node | Two nodes |
| --- | --- | --- |
| Ubuntu 24.04 in WSL 2 on Windows 11 | Supported | Supported. Two distributions on the same PC |
| Ubuntu 26.04 in WSL 2 on Windows 11 | Supported | Not tested |
| Ubuntu 24.04 without WSL | Supported | Not supported |
| Ubuntu 26.04 without WSL | Not tested | Not supported |
| Ubuntu 24.04 ARM64 without WSL | Single-node installation tested on OrbStack | Not supported |
| ARM64 in WSL 2 or other Ubuntu versions | Not supported | Not supported |

- The table shows what the installer sets up itself. To add other computers with Ubuntu and no WSL as nodes, follow [Nodes and storage](cluster.md).
- Use systemd on x86_64 or on a single Ubuntu 24.04 ARM64 (`aarch64`) node without WSL.
- Run the installer as a regular user who can use `sudo`.
- TCP ports 80, 443, 6443 and 10250 must be free.

Tests on x86_64 Ubuntu 24.04 virtual machines covered installation, adding a second node, storage and removal.

- On Ubuntu 24.04 without WSL, installation and removal were tested in virtual machines. The second node was joined by hand as described in [Nodes and storage](cluster.md). Real computers and joining a game are not tested.
- [Two-node test #144](https://github.com/astroneer-cluster/astroneeer-cluster/issues/144) ran real game servers on both Ubuntu VMs and confirmed separate saves. A Steam player joining the second node and node failure remain untested.
- In WSL, two nodes were tested with service images v0.1.0. The step in which the installer connects node 2 is not tested.
- One player tested the earlier game image for about 3 minutes on one WSL 2 node. Multiple players and long sessions remain untested.

**ARM64 test results**

Use one node and a separate `local-path` volume per static world. On Apple Silicon, the [OrbStack tests](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/verification/arm64-orbstack.md) retained both volumes and the server list on reinstall with both games stopped. The earlier v0.1.0 image failed at startup. A fresh 0.18.0 installation selected v0.1.1 with Wine 11.23 and left the game stopped. A separate server upgraded to v0.1.1 reached readiness and answered UDP probes from the Mac before and after restart. The Steam rejoin test used a local Wine 11.19 build, prepared game files and a temporary Mac UDP relay. External direct access and Playit on ARM64 remain unverified.

### Warnings before the installation

The installer shows a warning and continues in these cases.

- Heat slowed the CPU down for more than 1% of the uptime. Check the cooling and the fan control. On mini PCs and Apple T2 devices, check that the fans speed up when the temperature rises.
- Swap is in use.
- Docker containers are running.

A warning can be missing if the installer may not read the sensors or Docker.

## 1. Prepare Ubuntu

### WSL

Install a distribution in PowerShell. With one node you can also use `Ubuntu-26.04`.

```powershell
wsl.exe --install Ubuntu-24.04 --name Astroneer-1
```

Install a second distribution only if you want two nodes.

```powershell
wsl.exe --install Ubuntu-24.04 --name Astroneer-2
```

Both distributions use the name of the PC as their host name. Give each one a different name in its `/etc/wsl.conf`, run `wsl.exe --terminate <distribution>` in PowerShell and open it again.

```ini
[boot]
systemd=true

[network]
hostname=astroneer-1
```

### Ubuntu without WSL

If `ufw` is on, allow the internal traffic of K3s. With Playit your router needs no port forwarding.

```sh
sudo ufw allow from 10.42.0.0/16
sudo ufw allow from 10.43.0.0/16
```

## 2. Set up Playit

[Playit](https://playit.gg) is a tunnel service. It lets players reach your server without any change to your router. If players can reach this computer directly, go on with [Connect without Playit](#connect-without-playit).

1. Sign up for Playit and create an agent to get its **key**. The key has 64 hexadecimal digits.
2. Create UDP tunnels on the [tunnel page](https://playit.gg/account/tunnels). Every server needs its own UDP port. You can put several ports into one tunnel or create several tunnels.

| Field | One tunnel for N servers | Several tunnels |
| --- | --- | --- |
| Port type, Port count | UDP, the **number of servers** | UDP, in total at least the number of servers |
| Local IP | `10.43.0.203` | `10.43.0.203` for all of them |
| Local port | The **first number** of the public ports | The **same number** as the public port of each tunnel |
| PROXY protocol | Off | Off |
| Firewall | Public IP addresses of the players and of this computer | Public IP addresses of the players and of this computer |

- The public port numbers of your tunnels must all be different.
- Your Playit account decides how many ports you can create.
- Run each agent key in one place only. Two nodes need two agents.

The installer looks up the public addresses and ports with the key. A server keeps its port when you run the installer again. With several tunnels, the installer assigns the servers to them in turn. With two nodes, odd servers prefer the tunnels of the first agent and even servers those of the second.

### Connect without Playit

Choose `2` in the connection menu for each server that uses router forwarding. For a new server, check the public IPv4 address and LAN prefix before approving the initial allowlist. A same-LAN Steam join through the public address was tested. Off-LAN access remains unverified.

- The first server gets UDP port 8777, the next one 8778 and so on. The installer skips ports that another program uses. A server keeps its port when you run the installer again.
- Behind a router, forward each UDP port to the same port of this computer. At the end, the installer shows the ports and the address of this computer in your network. Give the computer a fixed address in the router.
- If your provider or a hosting company has its own firewall, open the UDP ports there too.
- You need a public IPv4 address. If the address that your router shows differs from `curl -4 https://api.ipify.org`, your provider shares one address among several customers. Use Playit then.
- When your public address changes, stop the servers and run the installer again. The game registers the address when it starts.
- Everybody on the internet can reach the open ports, so set a password to join. Playit has a firewall for this, a port of your computer does not.
- In WSL, other computers cannot reach the ports without your own changes to the network of Windows. This is not tested. Use Playit there.
- Two nodes set up by the installer need Playit.

### Restrict a new router connection

On a single Ubuntu host with a physical LAN interface, choose router forwarding to start with two sources. Check the gateway WAN address (/32) and the LAN prefix calculated from the local route. Confirm only if you have verified that the relay sees the original sources and replies return through the same UDP port. Everyone sharing an address is included. A gateway that rewrites sources requires filtering before translation. WSL and unattended setup cannot confirm this policy.

Choose `1` for UPnP. The installer asks separately before adding a mapping. If the router lacks UPnP, choose `2` for manual forwarding. Compare the WAN IPv4 address in the router settings with the public address on screen and review the LAN prefix before approving the allowlist. The installer verifies the policy before starting the game. For manual forwarding, use the UDP port shown at the end for both external and internal ports and set the target to the Ubuntu host’s LAN address. When deleting the server or uninstalling the cluster, remove the listed manual rule in the router settings. Check the policy with `astroctl acl list factory`. To allow a friend, use their public IPv4 address with `astroctl acl add factory 203.0.113.7 --apply`. The installer preserves your edits on a rerun. Test access from outside your LAN separately.

## 3. Install

Run this in the Ubuntu terminal. With two nodes, run it **on node 1 only**. The installer sets up node 2 from there.

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | bash
```

The installer follows the language of Ubuntu and uses English for other languages. To choose one, write `| ASTROCTL_LANG=en bash` with `en`, `ko` or `ja`. Run it with `bash` as a regular user, not with `sudo bash`. It asks for the `sudo` password when it needs it.

To read the script first, download it.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh
less ubuntu-setup.sh
bash ubuntu-setup.sh
```

| Question | Answer |
| --- | --- |
| Use Playit tunnels? | `yes` or `no`. The installer suggests `yes` in WSL and if you already use Playit, otherwise `no`. |
| Public IPv4 address that players use to reach this computer | Only asked without Playit. Press Enter if the suggestion is right. |
| Key of the first Playit agent | Only asked with Playit. The key from step 2. It is not shown on the screen. |
| WSL distribution to use as node 2 | A name from `wsl.exe --list`. Press Enter for one node. |
| Key of the second Playit agent | Only asked with two nodes |
| Host name of the management API | Press Enter to keep the suggestion. |
| How many game servers do you want to install? | A whole number from 1. See [how many servers are possible](#how-many-servers-are-possible). |
| Management ID of server | Asked for every server. Commands such as `astroctl start <ID>` and the storage of the world use it. **You cannot change it later.** |
| Server name shown in the game, password to join, Steam display name of the owner, maximum number of players | Asked for every server. Use only letters without accents, digits and ASCII symbols. |
| Start automatically when you sign in to Windows? | Only asked in WSL. `yes` is recommended. |

- A management ID starts with a lowercase letter and has up to 15 lowercase letters, digits and hyphens. Two hyphens in a row and a hyphen at the end are not allowed. `servers` and `game` are reserved. The suggestions are `factory`, `second`, `server-3`, `server-4` and so on.
- If you enter an owner, that person becomes the owner of the server when they join for the first time.
- After a wrong number, ID, name or password, the installer says why and asks again. After a wrong Playit key, host name or second node, it stops. Then run it again.
- For the automatic start, type the whole word `yes`. Any other answer means no.

WSL stops a distribution when no window is open, and your servers stop with it. If you answer `yes` to the automatic start, the installer adds a Windows scheduled task that keeps the distribution running. See [Keep WSL running](operate.md#keep-wsl-running).

### Install without questions

A [coding assistant](assistant.md) can ask you for the answers and run the installer. To do it yourself, write the answers into a file and the installer does not ask. The file contains keys and passwords, so make it readable only for you and keep it out of Git. The settings of each server have a number, such as `SERVER_1_` and `SERVER_2_`.

Create the file and open it. Do not type keys or passwords into a command, because the shell keeps its history.

```sh
(umask 077; touch ~/astro.env) && nano ~/astro.env
```

Enter these lines with your values. Save with `Ctrl+O` and `Enter`, then close the editor with `Ctrl+X`.

```ini
PLAYIT_KEY_1=<first key>
SERVER_COUNT=2
SERVER_1_ID=factory
SERVER_1_NAME=My Factory
SERVER_1_PASSWORD=<password to join>
SERVER_2_ID=moon
SERVER_2_NAME=My Moon
SERVER_2_PASSWORD=<password to join>
AUTOSTART=yes
```

Run the installer. The last command deletes the file after a successful installation.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh &&
  bash ubuntu-setup.sh --config ~/astro.env --yes &&
  rm ~/astro.env
```

To connect without Playit, write `PLAYIT=no` instead of the key. `PUBLIC_IP` sets the address and `SERVER_1_PORT` the UDP port of a server if you do not want the suggestions. For two nodes, add `PLAYIT_KEY_2=<second key>` and `NODE2_DISTRO=Astroneer-2`. If the installation fails, fix the cause and run the last commands again.

| Option | Effect |
| --- | --- |
| `--config FILE` | Read the answers from a file. The installer asks for missing ones. Without this option, astroctl 0.11.0 or later uses `~/.astroneer/.env` if it exists. |
| `--yes` | Skip the confirmation and use defaults for missing answers. The default for the server password is **no password**. |
| `--no-start` | Set everything up but do not start the games. |
| `--help` | Show all settings. |

During installation and updates, the installer creates `~/.astroneer/.env` with owner-only permissions (`0600`) if it is missing. It preserves existing files. The new file contains three blank settings, `SUDO_PASSWORD=`, `API_HOST=` and `ASTROCTL_LANG=`. Leave them blank to keep the defaults or shell settings. A nonempty `API_HOST` in the selected file overrides the shell. The [CLI language](astroctl.md) applies the next time you run astroctl.

If you run the astroctl 0.19.0 installer again, use `--config FILE` with a separate settings file that omits `ASTROCTL_LANG`. That installer rejects the key even when its value is blank.

With `curl` and a pipe, write the options after `bash -s --`.

astroctl 0.11.0 or later has two more settings for [nodes and storage](cluster.md), `STORAGE_CLASS` and `SERVER_1_NODE`, and `SUDO_PASSWORD` for [runs without a terminal](assistant.md#the-settings-file).

### How many servers are possible

| Part | Limit |
| --- | --- |
| Installer | 128 servers. The router does not support more. The installer stops before it changes anything. |
| Playit or your router | One UDP port for each server |
| Memory, CPU and disk of the PC | The installer does not check them. By default all games run on node 1, also with two nodes. Version 0.11.0 and later can [put a new server on another node](cluster.md#put-a-new-server-on-another-node-or-storage). |

The games start one after the other, so many servers take a long time. A setup with 100 servers was tested up to the deployment. 100 running games were not tested.

### What the installer does

| Step | What happens | Result |
| --- | --- | --- |
| 1 | Check the computer, install the needed Ubuntu packages and Node.js 24 | |
| 2 | Look up the Playit tunnels or choose the UDP ports, show a summary and ask for confirmation | |
| 3 | Install K3s v1.35.5 | `~/.kube/config`, `~/.astroneer/storage` |
| 4 | Install astroctl 0.19.0 | `/usr/local/bin/astroctl`, the host name of the management API in `/etc/hosts`. In WSL also `generateHosts=false` in `/etc/wsl.conf` |
| 5 | Create deployment files, certificates and tokens | `~/.astroneer/site`, `~/.astroneer/pki` |
| 6 | Connect node 2 if you use two nodes | Bridge `astro-br0`, namespace `astro-node2` |
| 7 | Deploy the services and, if you use it, the Playit agent, sign in to the management API, prepare the files for coding assistants | Namespaces `astro-router` and `astro-servers` |
| 8 | Write the game settings and start the games | PVC `saved-<ID>-0` |
| 9 | Add the automatic start to Windows if you answered `yes` in WSL | Task `Astroneer WSL <distribution>` |
| 10 | Check for UDP replies at the public address | |

If a step fails, fix the cause and run the same command again. It skips the steps that are done.

### Where the files are

All files for installation and operation are in `~/.astroneer`.

| Folder | Contents |
| --- | --- |
| `storage` | The worlds. Every server has a folder `pvc-<UID>_astro-servers_saved-<ID>-0`. Its `world` folder has the saved games and the settings. |
| `backup` | Backups of the worlds |
| `pki` | Certificates and management tokens. Back them up separately and do not share them. |
| `site` | Deployment files of the installer |
| `setup` | `servers.env` with the IDs and ports of your servers, which the next run needs, and `apply.log` of the last deployment. Versions up to 0.10.0 also leave working files such as `site.json` and downloads here. Version 0.11.0 and later keep only the working files of a failed run, in `failed-run`, until the installer runs again. From version 0.13.0 `network.env` keeps your choice about Playit. You can delete everything except `servers.env`, `network.env` and `acl.env`. Managed router ACL bindings and source facts are kept in the private `acl.env`. Keep this file alongside `servers.env` and `network.env`. |
| `.agents`, `.claude` | Optional files for [coding assistants](operate.md#manage-servers-with-a-coding-assistant), written by `astroctl init`. Keep `.agents/astroctl.sha256`. It shows which of these files you changed. |

Do not move or change files in `storage` while a server runs. Worlds from installers up to 0.6.0 can be in `/var/lib/rancher/k3s/storage`.

### Run it again and update

Run the same command again to add a server or to update to a new version. Existing worlds, management tokens and ports do not change. Players can lose the connection for a moment when the relay or the Playit agent restarts, so do this while nobody is online.

The certificates of the management API are valid for 397 days. Version 0.11.0 and later renew them when you run the installer in the last 120 days or after they have ended. Games keep running meanwhile. At the end of each run they show the day until which everything is valid. This includes the access to K3s, which K3s issues for 365 days. Version 0.10.0 and earlier do not renew them.

Before rerunning the installer to update or add a server, restore the original Pod template of each stopped server using shared files. Otherwise the installer may merge the two configurations. Run the installer with `--no-start`, save the new templates and reselect the builds before starting the servers. [Share game files](cluster.md#share-game-files)

To update the servers too, follow these steps.

1. Back up the world with `astroctl backup <ID> --context <context>`. The context is `astro-wsl` in WSL and `astroneer` on Ubuntu without WSL.
2. When everybody has left, stop the server with `astroctl stop <ID> --wait`.
3. Run the installation command again. It applies the new deployment settings to stopped servers and starts them. Add `--no-start` to leave them stopped.

A running server keeps its current settings. The installer does not change the game image. See [Change the game image](operate.md#change-the-game-image).

| Question on another run | Answer |
| --- | --- |
| Use Playit tunnels? | Press Enter to keep your choice. To change it, stop all servers first, because their addresses change. Without Playit, the installer removes the agent and its key from the cluster. |
| Playit key | The key you used before. The installer does not read it from the cluster. Two nodes need the second key too. |
| Host name of the management API | The name you used before. `grep '"url"' ~/.astroneer/auth.json` shows it. |
| Number of servers and management IDs | The installer suggests your last answers. Enter a larger number to add servers. |
| Name, password, owner and number of players of a server that has a world | Press Enter. The current settings stay. To change them, see [Server settings](settings.md). |

Earlier installers created `~/astro-setup`, `~/astro-pki`, `~/astro-site` and `~/astro-backup`. Another run moves them to `~/.astroneer`, so do not move or delete them yourself. Do not use an older copy of the script after that.

To use a specific version, replace `latest/download` in the address with, for example, `download/astroctl-v0.19.0`.

## 4. Join the game

Joining through Steam does not start a stopped server. If you used `--no-start`, ask an operator to [start the server](operate.md#basic-commands) before you join.

Check game readiness with `astroctl status factory`, replacing `factory` with your server ID. To verify external access, join from a different network using the advertised UDP address for direct access or the public Playit tunnel address. Confirm that the expected world opens.

At the end, the installer shows the address of each server and the number of replies from outside. In Steam, open **View → Game Servers → Favorites**, add `address:port` and join. The server and your game must have the same version.

If it shows `no reply from outside`, see [Troubleshooting](troubleshooting.md#no-reply-from-outside). [Operation](operate.md) explains how to manage the server from here.

## Uninstall

Run this on the computer with the installation, as a regular user who can use `sudo`.

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh | bash
```

The script asks all its questions first. Then it lists what it will delete and starts only after you confirm.

| Question | Default | Meaning |
| --- | --- | --- |
| Back up the worlds first? | `yes` | Stops the running games so that they save, writes a backup to `~/.astroneer/backup` and compares it with the original. If this fails, the script deletes nothing and starts the games again. |
| Name of the WSL distribution of node 2 | Leave it alone | Only asked with two nodes. If you leave it empty, only node 1 is removed. You can remove node 2 later with the same command in that distribution. |
| Also remove Node.js? | `no` | Only asked if Node.js is in `/usr/local`. Other programs may use it. |

> If you answer `no` to the backup, your worlds are gone and cannot be restored.

To uninstall with the defaults and without questions, use `| bash -s -- --yes`. You can also answer with the environment variables `BACKUP`, `REMOVE_NODE` and `NODE2_DISTRO`.

| Removed | Kept |
| --- | --- |
| K3s, the game servers, the Playit agent and the worlds | Backups in `~/.astroneer/backup` |
| The other installed files in `~/.astroneer`, with certificates, tokens and agent files | Your own files directly in `~/.astroneer` and agent files that you changed. This includes `.env` with keys and passwords, so delete it yourself. |
| This cluster in your kubeconfig and the `KUBECONFIG` setting for bash, zsh and fish | Other clusters in your kubeconfig and `.bak` files. With other clusters, the `KUBECONFIG` setting stays too. |
| The host name of the management API in `/etc/hosts` | `generateHosts=false` in `/etc/wsl.conf` |
| `astroctl` | Ubuntu packages such as `curl` and `openssl`, and `ufw` rules you added |
| The automatic start in Windows, node 2 and the bridge (WSL) | The agent and tunnels in your Playit account, port forwarding in your router |

- Everything inside `setup`, `pki`, `site` and `storage` is deleted, also files that you put there.
- Up to version 0.10.0, the script also deletes `~/.astroneer/cluster`. This installer does not create that folder. It comes from `astroctl cluster install` or from you and may hold older worlds, so move it elsewhere first. Later versions keep it.
- If K3s runs programs that this installer did not create, the script stops and changes nothing. It can check this only while K3s runs. If K3s is stopped, run `sudo systemctl start k3s` first.
- If you already ran `k3s-uninstall.sh` or the removal was interrupted, run the script again. It cleans up what is left.
- To delete one game server, see [Delete a single server](astroctl.md#delete-a-single-server). WSL distributions share one network, so removing node 2 alone also breaks the Pod network of node 1.
- To bring a world back from `worlds-*.tar.gz` after a new installation, see [Back up and restore a world](operate.md#back-up-and-restore-a-world). If the server has a different management ID now, add `--from <old ID>`.
