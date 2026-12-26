# Two live worlds on isolated K3s

Use [verify-live-worlds.ts](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/cli/src/exercises/verify-live-worlds.ts) to collect observations for [lifecycle and storage #4](https://github.com/astroneer-cluster/astroneeer-cluster/issues/4) and [live ingress #5](https://github.com/astroneer-cluster/astroneeer-cluster/issues/5). The script reads cluster resources, current game logs and the management API. It runs the router readiness CLI in control and `sha256sum` in the checker against its read-only game mount. It never submits actions, restarts workloads, edits storage or changes access rules. A zero exit covers only the observations collected. Issue #4 is complete. Issue #5 stays open for Direct addresses and the launcher check.

## Prepare the isolated exercise

Use two dedicated test worlds on one node, one controller, Traefik, separate retained claims and two approved test endpoints. Follow the [deployment guide](../../deploy/k3s/README.md) and [live Playit procedure](provisioning-verification.md#external-acceptance). Verify the context and `kube-system` UID against the test installation. Use its test CA, operator and viewer files. The shared client loads both credentials and uses only the operator's per-server read access here. The verifier needs Kubernetes read, Pod logs, exec and Traefik port-forward permissions. Synchronize clocks. Keep the output in a private directory outside Git.

1. Confirm the expected endpoint, advertised address, relay listener, game Service, Pod port and NetworkPolicy for each assignment. For launcher evidence, stage `CheckNetwork=true` in the isolated launcher's configuration **before installation**. Playit defaults to false and the provisioning ConfigMap is immutable. Check that both the local and external tests are allowed on this test network. Keep production access rules unchanged. See [launcher network check](https://github.com/astroneer-cluster/astro-checker/blob/main/docs/external-checks.md#launcher-network-check).
2. In Steam, create a different recognizable construction in each world. Record the descriptions privately. Save through the authenticated `POST /api/{id}/actions` route with a fresh `Idempotency-Key` and a body such as `{"type":"save_world","name":"A_marker"}`. Poll the returned `Location`. Record the scoped operation IDs and outcomes. An ambiguous result needs independent verification. Check the active world and named saves through `/status` and `/saves`.
3. Select a stable named save on each claim for the file comparison. Keep the two marker files distinct and inactive during the exercise so automatic saves and graceful shutdown can update the active file. If necessary, save under a new working name and verify that it became active before the baseline. Preserve each world's active name throughout. The verifier uses the [dedicated server filename convention](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/manual/en/settings.md#worlds-and-saves). A changed marker hash fails the comparison. Investigate the change before repeating the test.

## Capture each step

Run from the cluster repository with astroctl 0.2+ and `kubectl` on Linux. Select world A for the lifecycle exercise and keep B running. Set `EVIDENCE` to an existing private directory. Define the following function once.

```sh
umask 077
observe_worlds() {
  astroctl lab verify-live-worlds \
    --context "$TEST_CONTEXT" --kube-system-uid "$TEST_CLUSTER_UID" \
    --host "$TEST_HOST" --ca "$TEST_PKI/ingress-ca.crt" \
    --operator "$TEST_PKI/operator.token" --viewer "$TEST_PKI/viewer.token" \
    --server "$WORLD_A" "$WORLD_B" --marker A_marker B_marker "$@"
}
```

Run each row separately after the indicated operator action. Only an authorized test operator performs the transitions. Keep the original operation IDs, UTC times and rollout records with the observations.

| Operator action in the isolated fixture | Read-only observation |
| --- | --- |
| Verify both worlds are ready. | `observe_worlds > "$EVIDENCE/baseline.json"` |
| Quiesce joins to A, confirm no active players or pending actions, save and stop A through the management API. Wait for stop success and Pod removal. | `observe_worlds --step stopped --compare "$EVIDENCE/baseline.json" > "$EVIDENCE/stopped.json"` |
| Restart the test controller. Wait for the replacement to become ready. Replay A's stop with the original key and verify the same completed operation. | `observe_worlds --step control-restarted --compare "$EVIDENCE/stopped.json" > "$EVIDENCE/control.json"` |
| Start A through the API and wait for current readiness. Check both constructions through Steam. | `observe_worlds --step restarted --compare "$EVIDENCE/control.json" > "$EVIDENCE/restarted.json"` |
| Quiesce and save A again. Replace only its Pod while the StatefulSet stays at one replica. Wait for readiness and rejoin. | `observe_worlds --step replaced --compare "$EVIDENCE/restarted.json" > "$EVIDENCE/replaced.json"` |

The comparison checks the workload, bound PVC and backing volume identities, explicit retention, Pod ownership, current game container, settings and marker checksum. B must keep its original game instance. A must have a different Pod and container after each transition. The stopped observations carry A's last running evidence under `before_stop`. The router checks authenticated checker freshness against the current Pod and game start. The verifier compares the reported display name, active world, player limit, creative mode and access flags. Password contents, owner and player roles require separate private checks.

## Complete the live evidence

Record the following independently for each world. The verifier removes terminal colors, ignores RCON checks and uses timestamped events from the latest launch in the current game container. Missing events appear as `null`. The launcher fields know only the log of the earlier image. With `ghcr.io/astroneer-cluster/astroneer-game-server` they stay `null`, so read the PlayFab registration from the game log yourself. Capture a fresh launch if logs have rotated.

- `launcher.local_udp` and `launcher.external_udp` report the two [launcher network checks](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L354-L388). `network_result_at` dates either a positive or a negative result before `launch_at`. Only two positive results populate `network_at`. A local success with an external failure still requires external verification. The external service itself can fail.
- `launcher.playfab_at` dates the [new registration](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L762-L869). Record current registration and checker readiness separately.
- `players` counts connected IDs from the public session list, excluding explicit offline entries. A malformed list entry, duplicate connected ID or disagreement with `world.online_players` leaves the count unknown. The two counts are taken in sequence and cannot establish overlap.

| Evidence | Required manual record |
| --- | --- |
| Progress and isolation | Confirm both constructions and access settings after A starts and again after the separate Pod replacement. Record which player saw which world and when, using anonymous test labels. |
| Launcher and relay | Match the current startup and Service EndpointSlice to a timestamped external UDP round trip through the assigned relay before ready. Confirm no direct bypass. Retain the external and local results separately if only one check succeeds. |
| PlayFab and Steam | Verify both registrations remain active at their assigned endpoints. Record overlapping join and departure intervals from two independent Steam clients and confirm the intended worlds. |
| Stopped and unregistered attempts | For each state, record the observation window, client attempt, first packet at ingress, retries and eventual result. Distinguish no traffic observed from missing capture. Record authenticated start and retry timing for [router #10](https://github.com/astroneer-cluster/astro-router/issues/10). |

Share only sanitized summaries with the issue. Keep raw logs, credentials, player identities, saves and private deployment details outside the repository.
