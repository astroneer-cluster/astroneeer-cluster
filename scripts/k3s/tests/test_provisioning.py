"""Exercise the same inventory and admission functions as the deployed guard."""

import copy
import json
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
PROFILE = ROOT / "deploy/k3s/overlays/single-node-playit-provisioning"
FIXTURES = ROOT / "scripts/k3s/fixtures"
SHARED = ROOT / "deploy/k3s/base/provisioning"
sys.path.insert(0, str(SHARED))
import admission
import inventory


def fixture(name):
    return json.loads((FIXTURES / name).read_text())


class Protection(unittest.TestCase):
    def setUp(self):
        self.pool = fixture("reservations-v2.json")
        self.registry = json.loads((ROOT / "deploy/k3s/base/management/registry.json").read_text())
        self.slot = self.pool["slots"][2]
        self.registration = fixture("first-start.json")["registration"]
        self.template = json.loads((PROFILE / "template.json").read_text())

    def test_reinstall_preserves_live_dynamic_binding_and_rejects_legacy_changes(self):
        requested = copy.deepcopy(self.pool)
        del requested["slots"][2]["owner"]
        installed = inventory.merge(self.pool, requested, self.registry)
        self.assertEqual(installed, self.pool)
        requested["slots"][0]["owner"]["serverId"] = "other"
        with self.assertRaises(ValueError):
            inventory.merge(self.pool, requested, self.registry)

    def test_no_automatic_revision_change_for_v1_registrations(self):
        previous = fixture("reservations.json")
        with self.assertRaises(ValueError):
            inventory.merge(previous, self.pool, self.registry)
        previous["slots"] = previous["slots"][:2]
        del self.slot["owner"]
        self.assertEqual(inventory.merge(previous, self.pool, self.registry), self.pool)

    def test_collision_or_unequal_port_fails_closed(self):
        for field in ("ipv4", "listenerPort", "tunnelId", "id", "originServicePort"):
            pool = copy.deepcopy(self.pool)
            pool["slots"][2][field] = pool["slots"][0]["ipv4"] if field == "ipv4" else pool["slots"][3][field]
            with self.subTest(field=field), self.assertRaises(ValueError):
                inventory.validate(pool)

    def test_start_fixture(self):
        self.assertEqual(inventory.revision(self.slot), self.registration["status"]["routeRevision"])
        self.assertEqual(inventory.owned(self.pool, self.registration), self.slot)
        self.registration["metadata"]["uid"] = "replaced"
        with self.assertRaises(ValueError):
            inventory.owned(self.pool, self.registration)

    def test_reject_unapproved_workload(self):
        expected = admission.render(self.template, self.registration, self.slot)
        self.assertEqual(len(expected), 5)
        obj = expected[-1]
        self.assertEqual(obj["spec"]["replicas"], 0)
        admission.verify(obj, obj)
        for mutation in (
            {"hostNetwork": True}, {"serviceAccountName": "default"},
            {"volumes": [{"name": "bad", "hostPath": {"path": "/"}}]},
            {"containers": [{"name": "game", "image": "untrusted"}]},
        ):
            changed = copy.deepcopy(obj)
            changed["spec"]["template"]["spec"].update(mutation)
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                admission.verify(changed, obj)

    def test_issuer_marker_is_specific_to_current_registration(self):
        self.registration["status"].update(stage="prepare_resources", deadline="2099-01-01T00:00:00Z")
        uid = self.registration["metadata"]["uid"]
        marker = {
            "kind": "ConfigMap", "immutable": True,
            "metadata": {
                "name": "contract-test-checker-ready",
                "labels": {"games.astroneer-cluster.github.io/registration-uid": uid},
            },
            "data": {
                "registrationUid": uid, "secretName": "contract-test-checker-health-tls",
                "dnsName": "contract-test-checker.astro-servers.svc", "notAfter": "2099-01-01T00:00:00Z",
            },
        }
        admission.check_certificate(marker, self.registration)
        for key in marker["data"]:
            changed = copy.deepcopy(marker)
            changed["data"][key] = "unapproved"
            with self.subTest(key=key), self.assertRaises(ValueError):
                admission.check_certificate(changed, self.registration)

    def test_reservation_cannot_release_or_rewrite_endpoint(self):
        old = {"metadata": {}, "data": {"reservations.json": json.dumps(self.pool)}}
        for key in ("port", "owner"):
            pool = copy.deepcopy(self.pool)
            del pool["slots"][2][key]
            new = {"metadata": {}, "data": {"reservations.json": json.dumps(pool)}}
            with self.subTest(key=key), self.assertRaises(ValueError):
                admission.check_reservation(old, new, [])

    def test_api_and_relay_default_off(self):
        config = json.loads((PROFILE / "config.json").read_text())
        for feature in ("allow_new_registrations", "reserve_endpoints", "reconcile_servers"):
            self.assertIs(config["provisioning"][feature], False)
        self.assertEqual(config["provisioning"]["playit_slots"], [])
        for name in ("relay.yaml", "control.yaml"):
            self.assertIn('ROUTER_DYNAMIC_ROUTES_ENABLED, value: "false"', (SHARED / name).read_text())
