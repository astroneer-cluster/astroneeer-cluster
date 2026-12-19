"""Check the shared slot inventory against the static registry and revision vector."""

import hashlib
import json
import unittest
from ipaddress import IPv4Address
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "scripts/k3s/fixtures"


class ReservationFixture(unittest.TestCase):
    def setUp(self):
        inventory = json.loads((FIXTURES / "reservations.json").read_text())
        self.assertEqual(set(inventory), {"version", "slots"})
        self.assertIs(type(inventory["version"]), int)
        self.assertEqual(inventory["version"], 1)
        self.slots = inventory["slots"]

    def test_unique_bindings_and_last_free_slot(self):
        for field in ("id", "ipv4", "listenerPort"):
            self.assertEqual(len({slot[field] for slot in self.slots}), len(self.slots))
        owners = [slot["owner"] for slot in self.slots if "owner" in slot]
        self.assertEqual(len({owner["serverId"] for owner in owners}), len(owners))
        self.assertEqual([slot["id"] for slot in self.slots if "owner" not in slot], ["slot-04"])
        for slot in self.slots:
            self.assertEqual(set(slot) - {"owner"}, {
                "id", "ipv4", "port", "listenerPort", "gameServicePort", "advertisedIpv4",
            })
            self.assertEqual(str(IPv4Address(slot["ipv4"])), slot["ipv4"])
            self.assertEqual(slot["ipv4"], slot["advertisedIpv4"])
            self.assertEqual(slot["port"], 8777)
            for field in ("port", "listenerPort", "gameServicePort"):
                self.assertIs(type(slot[field]), int)
                self.assertIn(slot[field], range(1, 65536))
        for owner in owners:
            self.assertIn(owner["kind"], ("legacy", "registration"))
            fields = {"kind", "serverId"}
            if owner["kind"] == "registration":
                fields.add("uid")
            self.assertEqual(set(owner), fields)

    def test_legacy_assignments_match_static_registry(self):
        registry = ROOT / "deploy/k3s/base/management/registry.json"
        expected = json.loads(registry.read_text())["servers"]
        legacy = []
        for slot in self.slots:
            owner = slot.get("owner", {})
            if owner.get("kind") == "legacy":
                self.assertEqual(slot["gameServicePort"], 8777)
                legacy.append({
                    "server_id": owner["serverId"],
                    "endpoint": f'{slot["ipv4"]}:{slot["port"]}',
                    "listener_port": slot["listenerPort"],
                })
        fields = ("server_id", "endpoint", "listener_port")
        self.assertCountEqual(legacy, [{key: row[key] for key in fields} for row in expected])

    def test_dynamic_route_revision(self):
        registration = json.loads((FIXTURES / "registration.json").read_text())
        dynamic = [slot for slot in self.slots if slot.get("owner", {}).get("kind") == "registration"]
        self.assertEqual(len(dynamic), 1)
        slot = dynamic[0]
        owner = slot["owner"]
        self.assertEqual(owner["serverId"], registration["spec"]["serverId"])
        fields = [
            "v1", owner["uid"], owner["serverId"], slot["id"], slot["ipv4"],
            str(slot["port"]), str(slot["listenerPort"]), str(slot["gameServicePort"]),
            slot["advertisedIpv4"],
        ]
        digest = hashlib.sha256("\n".join(fields).encode("utf-8")).hexdigest()
        self.assertIn(f"`sha256:{digest}`", (ROOT / "docs/SPEC.md").read_text())


class PlayitReservationFixture(unittest.TestCase):
    def setUp(self):
        inventory = json.loads((FIXTURES / "reservations-v2.json").read_text())
        self.assertEqual(inventory["version"], 2)
        self.slots = inventory["slots"]

    def test_preserves_direct_routing_and_models_shared_playit_ipv4(self):
        direct = [slot for slot in self.slots if slot["ingress"] == "direct"]
        self.assertEqual([slot["owner"]["serverId"] for slot in direct], ["factory", "second"])
        legacy = json.loads((FIXTURES / "reservations.json").read_text())["slots"]
        for slot, prior in zip(direct, legacy[:2], strict=True):
            self.assertEqual({field: slot[field] for field in prior}, prior)
            self.assertNotIn("tunnelId", slot)
        playit = [slot for slot in self.slots if slot["ingress"] == "playit"]
        self.assertEqual({slot["ipv4"] for slot in playit}, {"192.0.2.3"})
        self.assertEqual([slot["port"] for slot in playit], [35769, 35770])
        self.assertEqual(len({slot["tunnelId"] for slot in playit}), len(playit))
        for slot in playit:
            for field in ("originServicePort", "listenerPort", "gameServicePort"):
                self.assertEqual(slot[field], slot["port"], field)
        for slot in self.slots:
            self.assertEqual(slot["advertisedIpv4"], slot["ipv4"])
            self.assertEqual(slot["advertisedPort"], slot["port"])
            self.assertEqual(slot["gamePodPort"], slot["port"])

    def test_playit_revision_can_be_recomputed(self):
        slot, = (slot for slot in self.slots if slot.get("owner", {}).get("kind") == "registration")
        owner = slot["owner"]
        keys = (
            "id", "ingress", "tunnelId", "originService", "originServicePort", "ipv4", "port",
            "listenerPort", "gameServicePort", "gamePodPort", "advertisedIpv4", "advertisedPort",
        )
        fields = ["v2", owner["uid"], owner["serverId"], *(str(slot[key]) for key in keys)]
        digest = hashlib.sha256("\n".join(fields).encode("utf-8")).hexdigest()
        self.assertIn(f"`sha256:{digest}`", (ROOT / "docs/playit-endpoint-v2.md").read_text())
