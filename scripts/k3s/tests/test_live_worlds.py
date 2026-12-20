import importlib.util
import json
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location("live_worlds", SCRIPTS / "verify-live-worlds.py")
live = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(live)


START = "2026-12-20T12:00:00Z"
LOGS = """2026-12-20T12:00:02Z INFO Checking Network Configuration...
2026-12-20T12:00:04Z INFO Network configuration looks good
2026-12-20T12:00:05Z INFO Preparing to start the Dedicated Server...
2026-12-20T12:01:09Z INFO Dedicated Server ready! Took 60 seconds to register
"""


class LiveWorlds(unittest.TestCase):
    def test_stopped_world_must_stay_stopped_while_observing_peer(self):
        args = SimpleNamespace(server=["a", "b"], marker=["a", "b"], step="stopped", kube_system_uid="lab")
        a = dict(server="a", game=None)
        b = dict(server="b", game={"pod_uid": "b"})
        seen = set()

        def inspect(server, *unused):
            if server == "a" and "b" in seen:
                return dict(server="a", game={"pod_uid": "unexpected"})
            seen.add(server)
            return deepcopy(a if server == "a" else b)

        with patch.object(live, "controller", return_value={"name": "control", "uid": "1"}), \
                patch.object(live.verify, "members"), patch.object(live.verify, "resource"), \
                patch.object(live, "workload", side_effect=inspect), \
                patch.object(live, "observe_game", return_value=b["game"]), self.assertRaises(RuntimeError):
            live.snapshot([], None, args)

    def test_ansi_launcher_distinguishes_both_sides_of_udp_from_rcon(self):
        for message, local, external in (
            ("Network configuration looks good", True, True),
            ("The server can be reached locally, but not from outside of the local network", True, False),
            ("The Server is not accessible from the local network", False, True),
            ("The Server is completely unreachable", False, False),
        ):
            with self.subTest(message=message):
                line = (f"2026-12-20T12:00:04.123456789Z [12:00:04] [INFO] \x1b[97m{message}\x1b[0m\n"
                        "2026-12-20T12:00:04.88Z [INFO] \x1b[97mRCON network configuration looks good\x1b[0m")
                logs = LOGS.replace(LOGS.splitlines()[1], line)
                actual = live.launcher(logs, START)
                self.assertEqual(actual.get("network_result_at"), "2026-12-20T12:00:04.123456789Z")
                self.assertIs(actual["local_udp"], local)
                self.assertIs(actual["external_udp"], external)
                self.assertEqual(actual["network_at"], actual["network_result_at"] if local and external else None)
        rcon_only = LOGS.replace("INFO Network", "INFO \x1b[97mRCON\x1b[0m Network")
        self.assertIsNone(live.launcher(rcon_only, START)["network_at"])

    def test_new_attempt_invalidates_previous_healthy_launch(self):
        pending = LOGS + "2026-12-20T12:02:02+00:00 INFO Checking Network Configuration...\n"
        current = live.launcher(pending + "not-a-timeZ INFO Dedicated Server ready!\n", START)
        for key in ("network_at", "network_result_at", "local_udp", "external_udp", "launch_at", "playfab_at"):
            self.assertIsNone(current[key])
        old = live.launcher(LOGS, "2026-12-20T12:01:10Z")
        self.assertIsNone(old["playfab_at"])
        self.assertIsNone(old["network_result_at"])

    def test_conflicting_or_invalid_session_entries_are_unknown(self):
        self.assertEqual(live.online_count([{"id": "gone", "inGame": False}], 0), 0)
        self.assertEqual(live.online_count([], 0), 0)
        for entries, count in (([{"id": "one"}, {"id": "one"}], 2),
                               ([{"id": "one", "in_game": False, "inGame": True}], 0),
                               ([{"id": "one", "online": "false"}], 1),
                               ([{"id": "one"}], None), ([None], 1)):
            with self.subTest(entries=entries):
                self.assertIsNone(live.online_count(entries, count))

    def test_launcher_requires_current_ordered_udp_check(self):
        actual = live.launcher(LOGS, START)
        self.assertEqual(actual["network_at"], "2026-12-20T12:00:04Z")
        self.assertEqual(actual["playfab_at"], "2026-12-20T12:01:09Z")
        for bad in (LOGS.replace("INFO Network", "INFO RCON network"),
                    LOGS.replace("12:00:04", "11:00:04"),
                    LOGS.replace("12:00:04", "12:00:06"),
                    LOGS.replace("Checking Network", "Skipped Network")):
            self.assertIsNone(live.launcher(bad, START)["network_at"])
        self.assertIsNone(live.launcher("", START)["playfab_at"])
        later = LOGS + "2026-12-20T12:10:10Z INFO Preparing to start the Dedicated Server...\n"
        self.assertIsNone(live.launcher(later, START)["network_at"])
        self.assertIsNone(live.launcher(later, START)["playfab_at"])

    def test_status_requires_current_positive_results_and_matching_save(self):
        status = {"server_id": "a", "server_name": "Game",
                  "world": {"max_players": 4, "name": "My Base", "creative_mode": False},
                  "access": {"has_password": True, "whitelist_only": False},
                  "local": {"state": "ready", "udp_bound": True, "rcon_responded": True,
                            "checked_at": "2026-12-20T12:01:10Z"}}
        actual = live.settings("a", status, "My Base", START, "2026-12-20T12:01:12Z")
        self.assertEqual(actual["max_players"], 4)
        self.assertEqual(actual["server_name"], "Game")
        for key, value in (("udp_bound", False), ("rcon_responded", False),
                           ("checked_at", START), ("checked_at", "2026-12-20T12:00:39Z")):
            bad = status | {"local": status["local"] | {key: value}}
            with self.assertRaises(RuntimeError):
                live.settings("a", bad, "My Base", START, "2026-12-20T12:01:12Z")
        with self.assertRaises(RuntimeError):
            live.settings("a", status, "other", START, "2026-12-20T12:01:12Z")

    def snapshot(self, step, a, control="c1"):
        def world(name, pod):
            return {"server": name, "claim_uid": name + "-claim", "volume": name + "-volume",
                    "workload_uid": name + "-sts",
                    "game": None if not pod else {
                        "pod_uid": pod, "started_at": START, "container_id": "container-" + pod,
                        "settings": {"max_players": 4}, "marker": name, "sha256": name * 64}}

        return {"step": step, "cluster_uid": "cluster", "control_uid": control,
                "worlds": [world("a", a), world("b", "b1")]}

    def test_control_restart_and_two_separate_pod_replacements(self):
        before = None
        for current in (self.snapshot("baseline", "a1"), self.snapshot("stopped", None),
                        self.snapshot("control-restarted", None, "c2"),
                        self.snapshot("restarted", "a2", "c2"), self.snapshot("replaced", "a3", "c2")):
            live.compare(current, before)
            before = current
        with self.assertRaises(RuntimeError):
            live.compare(self.snapshot("replaced", "a2", "c2"), self.snapshot("restarted", "a2", "c2"))
        with self.assertRaises(RuntimeError):
            live.compare(self.snapshot("control-restarted", None), self.snapshot("stopped", None))

    def test_rejects_shared_storage_mixed_evidence_and_lost_second_world(self):
        for key in ("claim_uid", "volume", "workload_uid"):
            baseline = self.snapshot("baseline", "a1")
            baseline["worlds"][1][key] = baseline["worlds"][0][key]
            with self.assertRaises(RuntimeError):
                live.compare(baseline, None)
        previous = self.snapshot("restarted", "a2")
        for change in ({"settings": {}}, {"sha256": "c" * 64}, {"pod_uid": "b2"},
                       {"container_id": "restarted"}):
            current = self.snapshot("replaced", "a3")
            current["worlds"][1]["game"].update(change)
            with self.assertRaises(RuntimeError):
                live.compare(current, previous)
        for key in ("cluster_uid", "step"):
            current = deepcopy(previous)
            current[key] = "wrong"
            with self.assertRaises(RuntimeError):
                live.compare(current, previous)

    def test_only_an_unambiguous_local_save_can_be_hashed(self):
        item = {"name": "My Base", "date": "2026.12.20-16.12.03"}
        self.assertEqual(live.save_path([item], "My Base"),
                         "/saved/SaveGames/My Base$2026.12.20-16.12.03.savegame")
        for entries, name in (([], "X"), ([item, item], "My Base"),
                              ([item | {"name": "../X"}], "../X"),
                              ([item | {"date": "../../X"}], "My Base")):
            with self.assertRaises(RuntimeError):
                live.save_path(entries, name)

    def test_workload_rejects_wrong_storage_and_ambiguous_or_still_running_pods(self):
        labels = {"app.kubernetes.io/name": "astroneer-game", "app.kubernetes.io/instance": "a"}
        claim = {"metadata": {"uid": "uid-a", "name": "saved-a-0"}, "status": {"phase": "Bound"},
                 "spec": {"volumeName": "vol-a"}}
        retention = {"whenDeleted": "Retain", "whenScaled": "Retain"}
        sts = {"metadata": {"uid": "sts-a"}, "spec": {"replicas": 1,
               "persistentVolumeClaimRetentionPolicy": retention}}
        pod = {"metadata": {"uid": "pod-a", "labels": labels, "name": "a-0", "ownerReferences": [
            {"uid": "sts-a", "kind": "StatefulSet", "controller": True}]},
            "spec": {"volumes": [{"name": "saved", "persistentVolumeClaim": {"claimName": "saved-a-0"}}],
                     "containers": [{"name": "game", "volumeMounts": [
                         {"name": "saved", "subPath": "world",
                          "mountPath": "/astrotux/AstroneerServer/Astro/Saved"}]},
                         {"name": "checker", "volumeMounts": [
                             {"name": "saved", "subPath": "world", "readOnly": True, "mountPath": "/saved"}]}]},
            "status": {"containerStatuses": [{"name": "game", "containerID": "one", "imageID": "image",
                                             "state": {"running": {"startedAt": START}}}]}}
        service = {"metadata": {}, "spec": {"selector": labels, "publishNotReadyAddresses": True,
                            "ports": [{"protocol": "UDP", "targetPort": "game", "port": 8777}]}}
        self.assertEqual(live.workload("a", sts, claim, [pod], service, False)["game"]["pod_uid"], "pod-a")
        wrong = deepcopy(pod)
        wrong["spec"]["containers"][1]["volumeMounts"][0]["subPath"] = "other"
        with self.assertRaises(RuntimeError):
            live.workload("a", sts, claim, [wrong], service, False)
        for pods, stopped in (([pod, pod], False), ([pod], True), ([], False)):
            with self.assertRaises(RuntimeError):
                live.workload("a", sts, claim, pods, service, stopped)
        sts["spec"]["replicas"] = 0
        self.assertIsNone(live.workload("a", sts, claim, [], service, True)["game"])
        with self.assertRaises(RuntimeError):
            live.workload("a", sts, claim, [pod], service, True)
        sts["spec"]["replicas"] = 1
        pod["spec"]["volumes"][0]["persistentVolumeClaim"]["claimName"] = "saved-b-0"
        with self.assertRaises(RuntimeError):
            live.workload("a", sts, claim, [pod], service, False)

    def test_probe_fails_closed_and_never_includes_raw_logs_or_player_identity(self):
        checked = "2026-12-20T12:01:12Z"
        reads = {
            "/api/a/status": {"server_id": "a", "server_name": "Game",
                              "world": {"name": "X", "max_players": 4, "creative_mode": False, "online_players": 1},
                              "access": {"has_password": True, "whitelist_only": False},
                              "local": {"state": "ready", "udp_bound": True,
                                        "rcon_responded": True, "checked_at": checked}},
            "/api/a/saves": {"active_save_name": "X",
                             "game_list": [{"name": "X", "date": "2026.12.20-16.12.03"}]},
            "/api/a/players": [{"id": "private-id", "name": "private-name", "category": "Admin"},
                               {"id": "offline", "name": "private", "in_game": False},
                               {"id": "old", "name": "private", "inGame": False}],
        }

        class Client:
            operator = "private"

            def request(self, method, path, expected, token):
                if method != "GET":
                    raise AssertionError("Only read operations are allowed")
                return reads[path], None

        def read(command, *args):
            if "logs" in args:
                return LOGS + "private-log\n"
            if "check-readiness" in args:
                return "ready\n" if args[-3:] == ("a", "pod-a", START) else "not ready\n"
            if "sha256sum" in args:
                return "a" * 64 + "  filename\n"
            raise AssertionError("Unexpected command")

        game = {"pod_uid": "pod-a", "started_at": START}
        with patch.object(live.verify, "kubectl", read), patch.object(live, "now", return_value=checked):
            result = live.observe_game([], Client(), "a", game, "X", "controller")
            self.assertNotIn("private", json.dumps(result))
            self.assertEqual(result["players"], 1)
            self.assertEqual(result["sha256"], "a" * 64)
            reads["/api/a/status"]["world"]["online_players"] = 0
            self.assertIsNone(live.observe_game([], Client(), "a", game, "X", "controller")["players"])
            with self.assertRaises(RuntimeError):
                live.observe_game([], Client(), "a", game | {"pod_uid": "wrong"}, "X", "controller")
