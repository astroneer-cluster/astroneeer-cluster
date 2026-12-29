# Troubleshooting

English · [한국어](../ko/troubleshooting.md) · [日本語](../ja/troubleshooting.md)

Replace `factory` in the examples with the management ID of your server and `$ctx` with the context. The context is `astro-wsl` in WSL and `astroneer` on Ubuntu without WSL.

## During the installation

| Message or symptom | What to do |
| --- | --- |
| `Another program or WSL distribution uses ports that K3s needs` | Close the program that uses the ports. If K3s runs in another WSL distribution, run `sudo k3s-killall.sh` there. |
| `No UDP tunnel was found for the agent` | Check that your tunnel belongs to the agent whose key you entered. |
| `Tunnel ...: change the Local port (...) to the public port (...)` | Set the Local port of the Playit tunnel to its public port. |
| `UDP ports with different numbers are needed` | Raise the Port count of a UDP tunnel or add tunnels. If you install only one server and your settings file has values with `SERVER_2_` or `SECOND_`, add `SERVER_COUNT=1`. |
| `The network of K3s from a deleted or stopped WSL distribution is still active`, `HTTPS was not ready in time` | Run `wsl.exe --shutdown` in PowerShell and run the installer again. This stops every distribution. |
| `The existing server ... is missing from your answers` | Enter the number and the management IDs of all installed servers. |
| `This cluster has a second node` | Enter `NODE2_DISTRO` and `PLAYIT_KEY_2`. |
| `The address of the running ... server differs from` its tunnel or the new one | Stop it with `astroctl stop <ID> --wait` and run the installer again. |
| `Both distributions have the same host name` | Give them different names with `hostname` in [step 1](install.md#wsl). |
| `... did not start` | The first download can take more than 15 minutes and continues. Wait a few minutes and run the installer again. It then starts the other servers and registers the automatic start. |

## No reply from outside

If the installer shows `no reply from outside` or Steam does not show the server, check these points in order. Without Playit, skip steps 2 and 3. Check that the router forwards the UDP port of the server to this computer, and that `PublicIP` is still your public address.

1. Run `astroctl --json status factory`. A stopped or starting server may return `HTTP 503`. If you stopped the server and want to reopen it, run `astroctl start factory --wait --timeout 1500`. Wait for `local.state` to show `ready` before trying Steam again.
2. Check that the Playit firewall allows the public IP address of the PC that wants to join. `curl -4 https://api.ipify.org` on that PC shows it. This is the most common cause. The check of the installer also needs the public IP address of the server computer.
3. Look at the log of the Playit agent.

   ```sh
   kubectl --context $ctx -n astro-router logs deploy/playit-agent --tail=20
   ```

   | Log | Meaning |
   | --- | --- |
   | `playit connected` | The agent works. Check the firewall and the tunnel settings. |
   | `tunnel_count=0` | The tunnel belongs to a different agent than the key. |
   | IPv6 `Network unreachable`, `SessionNotSetup` right after the start | You can ignore them if `playit connected` appears too. |

   If the agent stays in `ContainerCreating`, its key is missing. Run the installer again.
4. Check that no firewall or VPN on the PC blocks UDP.
5. Check that the server and your game have the same version. `build` in `astroctl --json status factory` shows the version of the server.

## A server stops or does not start

| Symptom | What to do |
| --- | --- |
| The servers stop when you close the WSL window | See [Keep WSL running](operate.md#keep-wsl-running). |
| The servers are down after `wsl.exe --shutdown` | Run `Get-ScheduledTask -TaskName 'Astroneer WSL *' \| Start-ScheduledTask` in PowerShell. The games need a few minutes to start. |
| `startup_timeout` during a start | The download of the game files took more than 15 minutes. It continues. Run `astroctl start factory --wait --timeout 1500` again after a few minutes. |
| The game does not start after you changed its image | Check whether you used astroctl 0.9.0 or earlier. Update it and follow [the steps](operate.md#change-the-game-image) again. |
| The Pod shows `Error` and the `stage-stop` log has `cp: cannot create regular file '/hook/deno'` | This happens on clusters built by hand with files from astroctl up to 0.2.0. Follow [these commands](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/guides/wsl-single-node.ko.md#wsl-재시작-후-게임-pod가-error일-때) (Korean page). The world stays. |

This command shows the log of the game.

```sh
kubectl --context $ctx -n astro-servers logs factory-0 -c game --tail=50
```

## Errors from astroctl

| Error | Meaning and what to do |
| --- | --- |
| `Unable to read /etc/rancher/k3s/k3s.yaml`, `Check the context and its permissions` | `kubectl` did not find its settings. Open a new terminal or run `export KUBECONFIG=$HOME/.kube/config`. If the error stays, check the server ID with `astroctl list`. |
| `HTTP 401` | The token is wrong or was replaced. Check the token file and sign in again. |
| `HTTP 403` | You have no permission for this server. |
| `HTTP 404` | The server ID or operation ID is wrong. |
| `HTTP 409` | Another operation is running or the server is not ready yet. Try again in a moment. |
| `HTTP 503` | The server is stopped or still starting. `status` of a stopped server always returns this error. |
| Certificate or HTTPS connection error | Check the address, the `--ca` file and the clock of the computer. `openssl x509 -enddate -noout -in ~/.astroneer/pki/ingress.crt` shows the last day of the certificate. If it has passed, run the installation command again. Version 0.11.0 and later renew the certificates. If another computer uses a copy of `ingress-ca.crt`, copy the file again afterwards. |

If this does not help, open an [issue](https://github.com/astroneer-cluster/astroneeer-cluster/issues) with the version of astroctl, the command and the error message. Remove keys, passwords and tokens first.
