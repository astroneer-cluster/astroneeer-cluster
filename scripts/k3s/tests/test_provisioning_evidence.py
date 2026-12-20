import importlib.util
import sys
import unittest
from pathlib import Path


SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location("verify_provisioning", SCRIPTS / "verify-provisioning.py")
verify = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verify)


class ProvisioningEvidence(unittest.TestCase):
    def test_last_slot_requires_exactly_one_success_and_a_pre_workload_failure(self):
        ready = {"state": "succeeded", "stage": "start_server"}
        exhausted = {
            "state": "failed", "stage": "reserve_endpoint", "error": {"code": "no_ingress_slot"},
        }
        self.assertEqual(verify.check_results("last-slot", {"a": ready, "b": exhausted}), ["a"])
        for wrong in ({"a": ready, "b": ready}, {"a": exhausted, "b": exhausted},
                      {"a": ready, "b": exhausted | {"stage": "prepare_resources"}}):
            with self.assertRaises(RuntimeError):
                verify.check_results("last-slot", wrong)

    def test_two_worlds_requires_distinct_endpoints(self):
        ready = {
            "state": "succeeded", "stage": "start_server",
            "endpoint": {"ipv4": "192.0.2.3", "port": 35769},
        }
        self.assertEqual(
            verify.check_results("two-worlds", {
                "a": ready, "b": ready | {"endpoint": {"ipv4": "192.0.2.3", "port": 35770}},
            }),
            ["a", "b"],
        )
        with self.assertRaises(RuntimeError):
            verify.check_results("two-worlds", {"a": ready, "b": ready})
