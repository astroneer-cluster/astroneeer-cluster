import importlib.util
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location("failures", SCRIPTS / "verify-provisioning-failures.py")
failures = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(failures)


class FailureEvidence(unittest.TestCase):
    def test_create_rejections_cover_auth_validation_and_a_fresh_legacy_key(self):
        client = Mock(operator="operator", viewer="viewer")
        failures.reject_invalid_creates(client, "provisioning-input")
        requests = client.request.call_args_list
        self.assertTrue(all(r.args[:2] == ("POST", "/api/servers") for r in requests))
        self.assertEqual([r.args[2] for r in requests], [401, 403, 400, 400, 400, 400, 409])
        self.assertIn("Cookie", requests[0].kwargs)
        self.assertEqual(requests[1].args[3], client.viewer)
        self.assertNotIn("Idempotency-Key", requests[2].kwargs)
        self.assertEqual(requests[-1].kwargs["body"], {"server_id": "factory"})
        self.assertTrue(all(r.kwargs.get("Idempotency-Key") != requests[-1].kwargs["Idempotency-Key"]
                            for r in requests[:-1]))

    def test_terminal_result_must_match_public_contract(self):
        result = dict(server_id="provisioning-deny", operation_id="api-id", stage="prepare_resources",
                      state="failed", error={"code": "admission_denied"}, external_join="unverified")
        def verify(item):
            failures.check_failure(item, "provisioning-deny", "api-id", "admission_denied")

        verify(result)
        for change in ({"operation_id": "api-other"}, {"server_id": "second"}, {"state": "running"},
                       {"error": {"code": "resource_conflict"}}, {"stage": "install_route"},
                       {"error": {"code": "admission_denied", "internal": "private"}},
                       {"token": "private"}, {"external_join": "verified"}):
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                verify(result | change)

    def test_denial_is_scoped_to_fixture_statefulset_creation_by_the_api(self):
        policy = failures.deny_workload("provisioning-deny", "test-policy")
        spec = policy["spec"]
        self.assertEqual(spec["matchConstraints"]["resourceRules"][0]["operations"], ["CREATE"])
        self.assertEqual(spec["matchConstraints"]["resourceRules"][0]["resources"], ["statefulsets"])
        condition = spec["matchConditions"][0]["expression"]
        for part in ("astro-servers", "provisioning-deny", "system:serviceaccount:astro-router:astro-api"):
            self.assertIn(part, condition)


if __name__ == "__main__":
    unittest.main()
