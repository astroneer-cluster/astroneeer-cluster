"""Offline checks only. All calls across the lab boundary are mocked."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import continuity as trial


class ContinuityTest(unittest.TestCase):
    def test_api_uses_local_endpoints_and_relay_remains_movable(self):
        import provision
        with patch.object(provision, "create") as create:
            provision.service("astro-router", "astro-api", [provision.port("https", 8443)], 30443, local=True)
            self.assertEqual(create.call_args.args[3]["externalTrafficPolicy"], "Local")
            provision.service("astro-router", "relay", [provision.port("game", 18777, True)], 30777)
            self.assertNotIn("externalTrafficPolicy", create.call_args.args[3])

    def test_only_elected_control_pod_is_deleted_with_uid_precondition(self):
        with patch.object(trial, "k") as command:
            trial.remove_leader("astro-router-control-abc-xyz", "original")
            args, kwargs = command.call_args
            self.assertEqual(args[0], "delete")
            self.assertIn("/namespaces/astro-router/pods/astro-router-control-abc-xyz", args[2])
            self.assertEqual(json.loads(kwargs["data"])["preconditions"], {"uid": "original"})
            self.assertNotIn("--force", args)

    def test_maintenance_edit_preserves_history_and_compares_version(self):
        state = {"server_id": "second", "intent": "automatic", "operations": [{"old": True}]}
        cm = {"metadata": {"resourceVersion": "9"}, "data": {"state.json": json.dumps(state)}}
        with patch.object(trial, "get", return_value=cm), patch.object(trial, "k") as command:
            trial.intent("automatic", "maintenance")
            ops = json.loads(command.call_args.args[-1])
            self.assertEqual(ops[0], dict(op="test", path="/metadata/resourceVersion", value="9"))
            self.assertEqual(json.loads(ops[1]["value"]), state)
            self.assertEqual(json.loads(ops[2]["value"]), dict(state, intent="maintenance"))
            with self.assertRaises(RuntimeError):
                trial.intent("running", "maintenance")
            self.assertEqual(command.call_count, 1)

    def test_lookup_and_replay_require_same_operation(self):
        op = {"server_id": "factory", "operation_id": "router-42", "action": "start", "state": "running"}
        with patch.object(trial, "api", side_effect=[op, dict(op, operation_id="router-43")]):
            with self.assertRaises(RuntimeError):
                trial.verify(op, "key", "running")

    def test_ambiguous_submit_keeps_the_key(self):
        op = {"server_id": "factory", "operation_id": "router-12345678-1234-1234-1234-123456789abc"}
        with patch.object(trial, "api", side_effect=[TimeoutError(), op]) as api, \
                patch.object(trial.time, "sleep"):
            self.assertEqual(trial.begin("factory", "start")[0], op)
            self.assertEqual(api.call_args_list[0], api.call_args_list[1])

    def test_health_hold_restores_service_on_failure(self):
        with patch.object(trial, "validate_lab"), patch.object(trial, "health_port") as port, \
                patch.object(trial, "begin", side_effect=RuntimeError("denied")):
            with self.assertRaises(RuntimeError):
                trial.pending()
            self.assertEqual([item.args for item in port.call_args_list], [(8443, 9443), (9443, 8443)])

    def test_pending_storage_refuses_a_grant_or_a_mount(self):
        for data in (dict(evidence={}, mount=None), dict(evidence=None, mount={})):
            with patch.object(trial, "authority", return_value=data):
                with self.assertRaises(RuntimeError):
                    trial.hold()

    def test_storage_checkpoint_survives_until_the_same_operation_completes(self):
        op = {"server_id": "factory", "operation_id": "router-42", "action": "start", "state": "queued"}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "cluster.uid").write_text("lab")
            with patch.object(trial, "ROOT", root), patch.object(trial, "CHECKPOINT", root / "checkpoint"), \
                    patch.object(trial, "validate_lab"), patch.object(trial, "hold") as hold, \
                    patch.object(trial, "ready"), patch.object(trial, "handover", return_value=True) as switch, \
                    patch.object(trial, "begin", return_value=(op, "key")), \
                    patch.object(trial, "wait_operation") as operation:
                trial.storage()
                self.assertEqual(hold.call_count, 2)
                switch.assert_called_once_with("second")
                trial.complete()
                self.assertEqual([call.args for call in operation.call_args_list],
                                 [(op, "key", "running"), (op, "key", "running"),
                                  (op, "key", "succeeded")])
                (root / "cluster.uid").write_text("different cluster")
                with self.assertRaises(RuntimeError):
                    trial.complete()

    def test_stop_uses_the_api_and_checks_the_retained_claim(self):
        volume = {"pvc_uid": "fixed"}
        state = {"intent": "stopped", "recovery": {"attempt": {"volume": volume}}}
        claim = {"metadata": {"uid": "fixed"}, "status": {"phase": "Bound"}}
        with patch.object(trial, "validate_lab"), patch.object(trial, "ready"), \
                patch.object(trial, "state", return_value=state), patch.object(trial, "handover", return_value=True), \
                patch.object(trial, "begin", return_value=({}, "key")) as api, \
                patch.object(trial, "wait_operation"), patch.object(trial, "check_udp"), \
                patch.object(trial.time, "sleep"), patch.object(trial, "k") as command, \
                patch.object(trial, "get", side_effect=[{"spec": {"replicas": 0}}, {"items": []}, claim]):
            trial.stop()
            api.assert_called_once_with("second", "stop")
            command.assert_not_called()

    def test_next_term_allows_standby_or_replacement_but_not_the_old_pod(self):
        before = ("lease", 7, "old", "pod-a")
        for after in (("lease", 8, "other", "pod-a"), ("new", 8, "other", "pod-b"),
                      ("lease", 9, "other", "pod-b")):
            with self.assertRaises(RuntimeError):
                trial.successor(before, after)
        for uid in ("pod-b", "pod-c"):
            self.assertTrue(trial.successor(before, ("lease", 8, "other", uid)))

    def test_https_failure_is_reported_after_service_and_operation_recovery(self):
        with patch.object(trial, "validate_lab"), patch.object(trial, "health_port") as port, \
                patch.object(trial, "begin", return_value=({}, "key")), \
                patch.object(trial, "wait_operation") as op, patch.object(trial, "ready"), \
                patch.object(trial, "handover", return_value=False):
            with self.assertRaisesRegex(RuntimeError, "HTTPS interrupted"):
                trial.pending()
            self.assertEqual(port.call_args.args, (9443, 8443))
            self.assertEqual(op.call_args.args, ({}, "key", "succeeded"))


if __name__ == "__main__":
    unittest.main()
