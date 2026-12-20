"""Observe two isolated game worlds. No lifecycle requests, saves or cluster edits."""

import argparse
import importlib.util
import json
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from management_client import Management, add_credentials


spec = importlib.util.spec_from_file_location("verify_provisioning", Path(__file__).with_name("verify-provisioning.py"))
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)

STEPS = ("baseline", "stopped", "control-restarted", "restarted", "replaced")
SERVERS = "astro-servers"
ROUTER = "astro-router"
INSTANCE = "app.kubernetes.io/instance"
REGISTRATION = "games.astroneer-cluster.github.io/registration-uid"
ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
UDP_RESULTS = {
    "Network configuration looks good": (True, True),
    "The server can be reached locally, but not from outside of the local network": (True, False),
    "The Server is not accessible from the local network": (False, True),
    "The Server is completely unreachable": (False, False),
}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def timestamp(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(parsed.tzinfo is not None, "Missing time zone")
    return parsed


def now():
    return datetime.now(timezone.utc).isoformat()


def launcher(logs, started):
    """Report the last launch attempt within this container, never a previous success."""
    start = timestamp(started)
    checking = result_at = local = external = launching = playfab = None
    for line in logs.splitlines():
        at, _, message = ANSI.sub("", line).strip().partition(" ")
        try:
            seen = timestamp(at)
        except (ValueError, RuntimeError):
            continue
        if seen < start or "rcon" in message.lower():
            continue
        if message.endswith("Checking Network Configuration..."):
            checking = seen
            result_at = local = external = launching = playfab = None
        elif message.endswith("Preparing to start the Dedicated Server..."):
            launching, playfab = at, None
            if not checking or not result_at or not checking <= timestamp(result_at) <= seen:
                result_at = local = external = None
            checking = None
        elif checking:
            for text, outcome in UDP_RESULTS.items():
                if message.endswith(text):
                    result_at, (local, external) = at, outcome
                    break
        elif launching and "Dedicated Server ready!" in message and seen >= timestamp(launching):
            playfab = at
    if not launching:
        result_at = local = external = None
    return {"network_at": result_at if local and external else None, "network_result_at": result_at,
            "local_udp": local, "external_udp": external, "launch_at": launching, "playfab_at": playfab}


def online_count(players, reported):
    """The public list normally contains online players only. Discard explicit offline records."""
    require(isinstance(players, list), "Missing player list")
    ids = set()
    for player in players:
        if not isinstance(player, dict):
            return None
        flags = [player[key] for key in ("in_game", "inGame", "online") if key in player]
        if any(not isinstance(flag, bool) for flag in flags) or len(set(flags)) > 1:
            return None
        if False in flags:
            continue
        player_id = player.get("id")
        if not isinstance(player_id, str) or not player_id.strip() or player_id in ids:
            return None
        ids.add(player_id)
    return len(ids) if type(reported) is int and reported == len(ids) else None


def settings(server, status, active, started, now):
    local, world, access = status["local"], status["world"], status["access"]
    require(status["server_id"] == server and local["state"] == "ready"
            and local["udp_bound"] is True and local["rcon_responded"] is True
            and local["checked_at"] and world and active and active.strip() and world["name"] == active,
            f"{server} needs a ready checker and matching active world")
    checked = timestamp(local["checked_at"])
    require(timestamp(started) < checked and 0 <= (timestamp(now) - checked).total_seconds() <= 30,
            f"{server} has a stale or mismatched observation")
    require(status["server_name"] and world["max_players"] and access
            and isinstance(access["has_password"], bool) and isinstance(access["whitelist_only"], bool),
            f"{server} access or world settings unavailable")
    return {"server_name": status["server_name"], "world": active, "max_players": world["max_players"],
            "has_password": access["has_password"], "whitelist_only": access["whitelist_only"],
            "creative_mode": world["creative_mode"]}


def save_path(entries, marker):
    saves = [entry for entry in entries if entry["name"] == marker]
    require(len(saves) == 1 and re.fullmatch(r"[^/\\$\x00-\x1f]+", marker)
            and re.fullmatch(r"\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d", saves[0]["date"]),
            "Expected one named save with a valid dedicated-server timestamp")
    return f"/saved/SaveGames/{marker}$" + saves[0]["date"] + ".savegame"


def workload(server, sts, claim, pods, service, stopped):
    for resource in (sts, claim, service, *pods):
        require(resource and not resource["metadata"].get("deletionTimestamp"),
                f"{server} resource missing or terminating")
    require(sts["spec"]["persistentVolumeClaimRetentionPolicy"] == {
        "whenDeleted": "Retain", "whenScaled": "Retain"} and claim["status"]["phase"] == "Bound"
        and claim["metadata"]["name"] == f"saved-{server}-0", f"{server} storage is not retained and bound")
    require(len(pods) == sts["spec"]["replicas"] == int(not stopped), f"{server} unexpected Pod count")
    result = {"server": server, "workload_uid": sts["metadata"]["uid"], "claim_uid": claim["metadata"]["uid"],
              "volume": claim["spec"]["volumeName"], "game": None}
    if stopped:
        return result
    pod, = pods
    meta = pod["metadata"]
    expected = {INSTANCE: server, "app.kubernetes.io/name": "astroneer-game"}
    registration = sts["metadata"].get("labels", {}).get(REGISTRATION)
    if registration:
        expected[REGISTRATION] = registration
        require(claim["metadata"]["labels"][REGISTRATION] == registration, "Claim registration mismatch")
    require(meta["name"] == f"{server}-0" and expected.items() <= meta["labels"].items()
            and any(ref.get("controller") and ref["kind"] == "StatefulSet"
                    and ref["uid"] == result["workload_uid"] for ref in meta["ownerReferences"]),
            f"{server} Pod owner mismatch")
    require(service["spec"]["selector"] == expected and service["spec"]["publishNotReadyAddresses"] is True
            and any(p["protocol"] == "UDP" and p["targetPort"] == "game" for p in service["spec"]["ports"]),
            f"{server} pre-ready UDP Service mismatch")
    require(any(v["name"] == "saved" and v["persistentVolumeClaim"]["claimName"] == claim["metadata"]["name"]
                for v in pod["spec"]["volumes"]), f"{server} saved volume mismatch")
    for name, path in (("game", "/astrotux/AstroneerServer/Astro/Saved"), ("checker", "/saved")):
        require(any(m["name"] == "saved" and m.get("subPath") == "world" and m["mountPath"] == path
                    and m.get("readOnly", False) == (name == "checker")
                    for c in pod["spec"]["containers"] if c["name"] == name for m in c["volumeMounts"]),
                f"{server} {name} saved mount mismatch")
    game, = [c for c in pod["status"]["containerStatuses"] if c["name"] == "game"]
    result["game"] = {"pod_uid": meta["uid"], "started_at": game["state"]["running"]["startedAt"],
                      "container_id": game["containerID"], "image": game["imageID"]}
    return result


def compare(current, previous):
    step = current["step"]
    require(step in STEPS, "Unknown observation step")
    a, b = current["worlds"]
    for key in ("server", "claim_uid", "volume", "workload_uid"):
        require(a[key] and b[key] and a[key] != b[key], f"Missing or shared {key}")
    stopped = step in ("stopped", "control-restarted")
    require(b["game"] and bool(a["game"]) != stopped, "Unexpected game state")
    if not stopped:
        for key in ("pod_uid", "sha256"):
            require(a["game"][key] != b["game"][key], f"Worlds share {key}")
    if step == "baseline":
        require(previous is None, "Baseline takes no previous snapshot")
        return
    require(previous and previous["cluster_uid"] == current["cluster_uid"]
            and previous["step"] == STEPS[STEPS.index(step) - 1], "Wrong cluster or previous step")
    if step == "control-restarted":
        require(previous["control_uid"] != current["control_uid"], "Control Pod did not change")
    for index, world in enumerate(current["worlds"]):
        old = previous["worlds"][index]
        for key in ("server", "workload_uid", "claim_uid", "volume"):
            require(world[key] == old[key], f"Changed {key} for {world['server']}")
        before = old["game"] or previous["before_stop"]
        if not world["game"]:
            current["before_stop"] = before
            continue
        game = world["game"]
        for key in ("settings", "marker", "sha256"):
            require(game[key] == before[key], f"Changed {key} for {world['server']}")
        for key in ("pod_uid", "container_id"):
            require((game[key] == before[key]) == (index == 1), f"Unexpected {key} for {world['server']}")


def observe_game(command, client, server, game, marker, controller):
    def read(route):
        return client.request("GET", f"/api/{server}/{route}", 200, client.operator)[0]

    started = game["started_at"]
    ready = verify.kubectl(command, "-n", ROUTER, "exec", controller, "-c", "control", "--",
                           "/usr/local/bin/astro-router", "check-readiness", server, game["pod_uid"], started)
    require(ready.strip() == "ready", f"{server} failed the current-instance readiness probe")
    status, players, saves = read("status"), read("players"), read("saves")
    current = settings(server, status, saves["active_save_name"], started, now())
    count = online_count(players, status["world"].get("online_players"))
    path = save_path(saves["game_list"], marker)
    digest = verify.kubectl(command, "-n", SERVERS, "exec", f"{server}-0", "-c", "checker", "--",
                            "sha256sum", "--", path).split()[0]
    require(re.fullmatch(r"[0-9a-f]{64}", digest), "Missing save checksum")
    logs = verify.kubectl(command, "-n", SERVERS, "logs", f"{server}-0", "-c", "game",
                          "--timestamps", f"--since-time={started}")
    return game | {"settings": current, "checked_at": status["local"]["checked_at"], "players": count,
                   "marker": marker, "sha256": digest, "launcher": launcher(logs, started)}


def controller(command):
    pods = verify.members(command, ROUTER, "pods", "app.kubernetes.io/name=astro-router-control")
    require(len(pods) == 1 and not pods[0]["metadata"].get("deletionTimestamp")
            and any(c["type"] == "Ready" and c["status"] == "True" for c in pods[0]["status"]["conditions"]),
            "Expected a single ready controller")
    return pods[0]["metadata"]


def snapshot(command, client, args):
    def inspect(server):
        def get(kind, name):
            return verify.resource(command, SERVERS, kind, name)

        stopped = server == args.server[0] and args.step in ("stopped", "control-restarted")
        return workload(server, get("statefulset", server), get("pvc", f"saved-{server}-0"),
                        verify.members(command, SERVERS, "pods", f"{INSTANCE}={server}"),
                        get("service", f"{server}-game"), stopped)

    control = controller(command)
    worlds = [inspect(server) for server in args.server]
    observations = {}
    for world, marker in zip(worlds, args.marker):
        if world["game"]:
            server = world["server"]
            observations[server] = observe_game(command, client, server, world["game"], marker, control["name"])
    for world in worlds:
        require(inspect(world["server"]) == world, "Game instance changed during observation")
        world["game"] = observations.get(world["server"])
    require(controller(command)["uid"] == control["uid"], "Controller changed during observation")
    return {"cluster_uid": args.kube_system_uid, "control_uid": control["uid"], "step": args.step,
            "observed_at": now(), "worlds": worlds,
            "manual_evidence_required": ["gameplay restoration", "external UDP and relay path",
                                         "concurrent PlayFab and Steam sessions", "first packet and retries"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    add_credentials(parser)
    parser.add_argument("--context", required=True)
    parser.add_argument("--kube-system-uid", required=True)
    parser.add_argument("--server", nargs=2, required=True, metavar=("A", "B"))
    parser.add_argument("--marker", nargs=2, required=True, metavar=("SAVE_A", "SAVE_B"))
    parser.add_argument("--step", choices=STEPS, default="baseline")
    parser.add_argument("--compare", type=Path, help="JSON from the preceding step")
    args = parser.parse_args()
    if not args.context.strip() or len(set(args.server)) != 2 or any(
            s == "servers" or not re.fullmatch(r"[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?", s) for s in args.server):
        parser.error("Provide a test context and two distinct valid server IDs")
    if (args.step == "baseline") != (args.compare is None):
        parser.error("Provide --compare for every step after baseline")
    previous = json.loads(args.compare.read_text()) if args.compare else None
    command = ["kubectl", "--context", args.context]
    uid = verify.kubectl(command, "get", "namespace", "kube-system", "-o", "jsonpath={.metadata.uid}")
    require(uid and uid == args.kube_system_uid, "Unexpected cluster UID")
    with verify.forwarded_ingress(command) as port:
        current = snapshot(command, Management(args, "127.0.0.1", port), args)
    compare(current, previous)
    print(json.dumps(current, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from None
