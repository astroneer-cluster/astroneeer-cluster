"""Exercise the same inventory and admission functions as the deployed guard."""

import copy
import json
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch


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

    def test_hook_changes_require_exact_approval_and_a_new_revision(self):
        self.assertEqual(self.template["revision"], "playit-v2-2")
        previous = copy.deepcopy(self.registration)
        previous["spec"]["templateRevision"] = "playit-v2-1"
        with self.assertRaises(ValueError):
            admission.render(self.template, previous, self.slot)
        expected = admission.render(self.template, self.registration, self.slot)[-1]
        changed = copy.deepcopy(expected)
        pod = changed["spec"]["template"]["spec"]
        game, = (c for c in pod["containers"] if c["name"] == "game")
        game["lifecycle"]["preStop"]["exec"]["command"] = ["true"]
        with self.assertRaises(ValueError):
            admission.verify(changed, expected)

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


class DirectProtection(unittest.TestCase):
    def setUp(self):
        self.pool = fixture("reservations.json")
        self.slot = self.pool["slots"][2]
        self.registration = fixture("first-start.json")["registration"]
        self.registration["status"].update(
            stage="prepare_resources", resourcesPrepared=False, deadline="2099-01-01T00:00:00Z",
            endpoint=dict(ipv4="192.0.2.3", port=8777),
            routeRevision="sha256:4f869d4f472e11047c633097472045c06dc51379a006ed8e6d6c83abffbf7171")
        self.profile = PROFILE.parent / "single-node-direct-provisioning"

    def test_v1_reinstall_preserves_dynamic_owner_and_revision(self):
        registry = json.loads((ROOT / "deploy/k3s/base/management/registry.json").read_text())
        requested = copy.deepcopy(self.pool)
        del requested["slots"][2]["owner"]
        self.assertEqual(inventory.merge(None, requested, registry), requested)
        self.assertEqual(inventory.merge(self.pool, requested, registry), self.pool)
        self.assertEqual(inventory.owned(self.pool, self.registration), self.slot)
        self.slot["gameServicePort"] = 8777
        with self.assertRaises(ValueError):
            inventory.owned(self.pool, self.registration)
        with self.assertRaises(ValueError):
            inventory.merge(fixture("reservations-v2.json"), requested, registry)

    def test_direct_reservation_requires_approved_address_and_provider(self):
        def config(pool):
            return dict(metadata={}, data={"reservations.json": json.dumps(pool)})

        after = config(self.pool)
        del self.slot["owner"]
        before = config(self.pool)
        self.registration["status"]["stage"] = "reserve_endpoint"
        origins = json.loads((self.profile / "origins.json").read_text())
        with patch.object(admission, "get", return_value=self.registration):
            admission.check_reservation(before, after, origins)
            for changes in ({"direct_ipv4": "192.0.2.4"}, {"port": 8778}, {"slot_id": "other"}):
                with self.subTest(changes=changes), self.assertRaises(ValueError):
                    admission.check_reservation(before, after, [{**origins[0], **changes}])
            with self.assertRaises(ValueError):
                admission.check_reservation(before, after, json.loads((PROFILE / "origins.json").read_text()))
            with self.assertRaises(ValueError):
                admission.check_reservation(before, config(fixture("reservations-v2.json")), origins)

    def test_direct_approval_rejects_malformed_or_ambiguous_origins(self):
        origin = json.loads((self.profile / "origins.json").read_text())[0]
        for invalid in ({"service": "malformed/name"}, {"unknown": True}, {"port": 8777.0}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                inventory.require(admission.approved_origin(self.slot, [{**origin, **invalid}]))
        for ip in ("0.0.0.0", "127.0.0.1", "224.0.0.1", "255.255.255.255"):
            with self.subTest(ip=ip), self.assertRaises(ValueError):
                inventory.require(admission.approved_origin({**self.slot, "ipv4": ip}, [{**origin, "direct_ipv4": ip}]))
        with self.assertRaises(ValueError):
            admission.approved_origin(self.slot, [origin, origin])

    def test_only_version_port_token_and_storage_differ_from_approved_bundle(self):
        for topology, storage in (("single", "local-path"), ("multi", "astro-worlds")):
            profile = PROFILE.parent / f"{topology}-node-direct-provisioning"
            expected = json.loads((PROFILE / "template.json").read_text())
            expected["revision"] = f"direct-v1-{topology}-2"
            expected["resources"][2]["spec"]["ports"][0]["port"] = "${GAME_SERVICE_PORT}"
            claim, = expected["resources"][-1]["spec"]["volumeClaimTemplates"]
            claim["spec"]["storageClassName"] = storage
            self.assertEqual(json.loads((profile / "template.json").read_text()), expected)

    def test_direct_resources_and_scale_gate(self):
        for topology, storage in (("single", "local-path"), ("multi", "astro-worlds")):
            profile = PROFILE.parent / f"{topology}-node-direct-provisioning"
            config = json.loads((profile / "config.json").read_text())["provisioning"]
            template = json.loads((profile / "template.json").read_text())
            self.assertFalse(any(config[k] for k in ("allow_new_registrations", "reserve_endpoints",
                                                    "reconcile_servers", "direct_slots", "playit_slots")))
            self.assertEqual(config["template_revision"], template["revision"])
            self.registration["spec"]["templateRevision"] = template["revision"]
            settings, _, game, checker, parent = admission.render(template, self.registration, self.slot)
            self.assertEqual(settings["data"], {"PUBLIC_IP": "192.0.2.3", "SERVER_PORT": "8777"})
            self.assertEqual(game["spec"]["ports"], [dict(name="game", protocol="UDP", port=8778, targetPort="game")])
            self.assertTrue(game["spec"]["publishNotReadyAddresses"])
            self.assertEqual([p["port"] for p in checker["spec"]["ports"]], [8443, 8444])
            spec = parent["spec"]
            self.assertEqual(spec["replicas"], 0)
            self.assertEqual(spec["template"]["spec"]["containers"][0]["ports"][0]["containerPort"], 8777)
            self.assertEqual(spec["volumeClaimTemplates"][0]["spec"]["storageClassName"], storage)
            self.assertEqual(spec["persistentVolumeClaimRetentionPolicy"], dict(whenDeleted="Retain", whenScaled="Retain"))
            self.assertEqual(spec["volumeClaimTemplates"][0]["metadata"]["labels"], game["spec"]["selector"])
            metadata = dict(uid="live-workload")
            parent["metadata"].update(metadata)
            self.registration["status"].update(stage="start_server", resourcesPrepared=True)
            request = dict(namespace="astro-servers", operation="UPDATE", subResource="scale",
                           name="contract-test", userInfo=dict(username=admission.CONTROL),
                           oldObject=dict(metadata=metadata), object=dict(kind="Scale", spec=dict(replicas=1)))
            origins = json.loads((self.profile / "origins.json").read_text())
            pool = dict(data={"reservations.json": json.dumps(self.pool)})
            with patch.object(admission, "get", side_effect=[self.registration, pool, parent]):
                if topology == "single":
                    admission.admit(request, template, origins)
                else:
                    with self.assertRaises(ValueError):
                        admission.admit(request, template, origins)

    @unittest.skipUnless(shutil.which("kubectl"), "requires kubectl and PyYAML")
    def test_rendered_direct_profiles(self):
        import yaml

        for topology, storage in (("single", "local-path"), ("multi", "astro-worlds")):
            profile = PROFILE.parent / f"{topology}-node-direct-provisioning"
            rendered = subprocess.check_output(["kubectl", "kustomize", profile], text=True)
            objects = {(r["kind"], r["metadata"]["name"]): r for r in yaml.safe_load_all(rendered)}
            self.assertNotIn(("Deployment", "playit-agent"), objects)
            guard = objects["Deployment", "astro-admission"]["spec"]["template"]["spec"]
            bundle, = (v["configMap"]["name"] for v in guard["volumes"] if v["name"] == "provisioning")
            config = objects["ConfigMap", bundle]
            self.assertTrue(config["immutable"])
            self.assertEqual(config["data"]["template.json"], (profile / "template.json").read_text())
            origins = json.loads(config["data"]["origins.json"])
            policy = objects["NetworkPolicy", "relay-from-game-ingress"]["spec"]["ingress"][0]
            for slot in self.pool["slots"][2:]:
                self.assertTrue(admission.approved_origin(slot, origins))
                service = objects["Service", slot["id"] + "-relay"]["spec"]
                self.assertEqual(service["type"], "ClusterIP")
                self.assertEqual(service["ports"], [dict(name="game", protocol="UDP", port=8777,
                                                         targetPort=slot["listenerPort"])])
                self.assertIn(dict(protocol="UDP", port=slot["listenerPort"]), policy["ports"])
            for name in ("factory", "second"):
                spec = objects["StatefulSet", name]["spec"]
                self.assertEqual(spec["volumeClaimTemplates"][0]["spec"]["storageClassName"], storage)
            for name in ("astro-api", "astro-router-control", "astro-router-relay"):
                spec = objects["Deployment", name]["spec"]
                if topology == "multi":
                    self.assertEqual(spec["replicas"], 0)
                if name != "astro-router-relay":
                    volumes = spec["template"]["spec"]["volumes"]
                    self.assertIn(dict(name="provisioning", configMap={"name": bundle}), volumes)
