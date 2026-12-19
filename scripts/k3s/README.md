# K3s Operations Scripts

This directory will contain the following operations scripts once the application manifests are ready.

| File | Responsibility |
| --- | --- |
| `bootstrap.sh` | Check cluster prerequisites and storage readiness. |
| `deploy.sh` | Validate and apply manifests for the selected context and overlay. |
| `verify.sh` | Check API access boundaries, game readiness, and each server's PVC. |
| `backup-worlds.sh` | Back up each server's `Astro/Saved` directory outside the cluster. |
| `restore-worlds.sh` | Restore a selected backup to the server's PVC while its game server is stopped. |

Pass the target context and server ID to the scripts. Preserve world data through command failures and application scale-down. Verify the target server and PVC before restoring.
