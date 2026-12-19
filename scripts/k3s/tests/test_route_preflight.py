"""Contract checks for synthetic Kubernetes reads, independent of a live cluster."""

import json
import unittest
from copy import deepcopy
from datetime import datetime
from ipaddress import IPv4Address
from pathlib import Path


FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
UID_LABEL = "games.astroneer-cluster.github.io/registration-uid"


class RoutePreflight(unittest.TestCase):
    def setUp(self):
        self.responses = json.loads((FIXTURES / "route-preflight.json").read_text())
        self.inventory = (FIXTURES / "reservations-v2.json").read_text()
        self.slot, = (s for s in json.loads(self.inventory)["slots"]
                      if s.get("owner", {}).get("kind") == "registration")
        self.server = self.slot["owner"]["serverId"]
        self.labels = {
            "app.kubernetes.io/name": "astroneer-game",
            "app.kubernetes.io/instance": self.server,
            UID_LABEL: self.slot["owner"]["uid"],
        }

    def check_status(self, registration):
        accepted = json.loads((FIXTURES / "registration.json").read_text())
        self.assertEqual(registration["spec"], accepted["spec"])
        self.assertEqual(registration["metadata"]["uid"], self.labels[UID_LABEL])
        status = registration["status"]
        self.assertEqual((status["state"], status["stage"]), ("running", "install_route"))
        self.assertIs(status["resourcesPrepared"], True)
        self.assertEqual(status["externalJoin"], "unverified")
        self.assertNotIn("errorCode", status)
        self.assertGreater(datetime.fromisoformat(status["deadline"]),
                           datetime.fromisoformat(accepted["spec"]["acceptedAt"]))
        self.assertEqual(status["endpoint"], {"ipv4": self.slot["ipv4"], "port": self.slot["port"]})
        self.assertEqual(status["routeRevision"],
                         "sha256:58996174fa49988129b2eea84abb7183d2a5d6d31a5da8612d04ed2473145c8a")

    def check_workload(self, workload):
        spec = workload["spec"]
        self.assertEqual(spec["selector"], {"matchLabels": self.labels})
        self.assertEqual(spec["template"]["metadata"]["labels"], self.labels)
        self.assertEqual(spec["serviceName"], self.server + "-pods")
        self.assertEqual(spec["replicas"], 0)
        self.assertEqual(spec["persistentVolumeClaimRetentionPolicy"],
                         {"whenDeleted": "Retain", "whenScaled": "Retain"})
        claim, = spec["volumeClaimTemplates"]
        self.assertEqual(claim["metadata"], {"name": "saved", "labels": self.labels})
        pod = spec["template"]["spec"]
        self.assertEqual(pod["serviceAccountName"], "astro-game")
        self.assertIs(pod["automountServiceAccountToken"], False)
        game, checker = pod["containers"]
        self.assertEqual(game["name"], "game")
        self.assertEqual(game["ports"], [
            {"name": "game", "protocol": "UDP", "containerPort": self.slot["gamePodPort"]}
        ])
        self.assertEqual(checker["name"], "checker")
        self.assertEqual(checker["env"], [{"name": "CHECKER_SERVER_ID", "value": self.server}])
        self.assertEqual(checker["ports"], [
            {"name": "health", "protocol": "TCP", "containerPort": 8443},
            {"name": "management", "protocol": "TCP", "containerPort": 8444},
        ])

    def check_services(self, responses):
        for key in ("game", "checker", "origin"):
            spec = responses[key]["spec"]
            self.assertEqual(spec["type"], "ClusterIP")
            self.assertTrue(IPv4Address(spec["clusterIP"]).is_private)
            self.assertNotIn("externalIPs", spec)
            self.assertNotIn("externalName", spec)
            if key != "origin":
                self.assertEqual(spec["selector"], self.labels)
        game = responses["game"]["spec"]
        self.assertIs(game["publishNotReadyAddresses"], True)
        self.assertEqual(game["ports"], [
            {"name": "game", "port": self.slot["gameServicePort"], "protocol": "UDP", "targetPort": "game"}
        ])
        self.assertEqual(responses["checker"]["spec"]["ports"], [
            {"name": "health", "port": 8443, "protocol": "TCP", "targetPort": "health"},
            {"name": "management", "port": 8444, "protocol": "TCP", "targetPort": "management"},
        ])
        origin = responses["origin"]["spec"]
        self.assertFalse(origin.get("publishNotReadyAddresses", False))
        self.assertEqual(origin["selector"], {"app.kubernetes.io/name": "astro-router-relay"})
        self.assertEqual(origin["ports"], [
            {"name": "game", "port": self.slot["originServicePort"],
             "protocol": "UDP", "targetPort": self.slot["listenerPort"]}
        ])

    def check_relay(self, origin, slices):
        self.assertEqual(slices["apiVersion"], "discovery.k8s.io/v1")
        self.assertEqual(slices["kind"], "EndpointSliceList")
        self.assertTrue(slices["metadata"]["resourceVersion"])
        self.assertFalse(slices["metadata"].get("continue"))
        self.assertTrue(slices["items"])
        for item in slices["items"]:
            self.assertEqual(item["kind"], "EndpointSlice")
            self.assertEqual(item["addressType"], "IPv4")
            self.assertEqual(item["ports"], [
                {"name": "game", "protocol": "UDP", "port": self.slot["listenerPort"]}
            ])
            metadata = item["metadata"]
            self.assertEqual(metadata["namespace"], "astro-router")
            self.assertEqual(metadata["labels"]["kubernetes.io/service-name"], self.slot["originService"])
            self.assertEqual(metadata["labels"]["endpointslice.kubernetes.io/managed-by"],
                             "endpointslice-controller.k8s.io")
            self.assertTrue(metadata["name"] and metadata["uid"] and metadata["resourceVersion"])
            self.assertEqual(metadata["ownerReferences"], [
                {"controller": True, "kind": "Service", "apiVersion": "v1",
                 "name": self.slot["originService"], "uid": origin["metadata"]["uid"]}
            ])
            self.assertTrue(item["endpoints"])
            for endpoint in item["endpoints"]:
                address, = endpoint["addresses"]
                self.assertTrue(IPv4Address(address).is_private)
                self.assertIs(endpoint["conditions"]["ready"], True)
                self.assertIs(endpoint["conditions"]["terminating"], False)
                target = endpoint["targetRef"]
                self.assertEqual((target["kind"], target["namespace"]), ("Pod", "astro-router"))
                self.assertTrue(target["name"] and target["uid"])

    def check_snapshot(self, responses):
        expected = {
            "registration": ("AstroneerServer", self.server),
            "inventory": ("ConfigMap", "astro-route-reservations"),
            "workload": ("StatefulSet", self.server),
            "game": ("Service", self.server + "-game"),
            "checker": ("Service", self.server + "-checker"),
            "origin": ("Service", self.slot["originService"]),
        }
        self.assertEqual(set(responses), set(expected) | {"slices"})
        for key, (kind, name) in expected.items():
            resource = responses[key]
            metadata = resource["metadata"]
            self.assertEqual((resource["kind"], metadata["name"]), (kind, name))
            self.assertEqual(metadata["namespace"], "astro-router" if key == "origin" else "astro-servers")
            self.assertTrue(metadata["resourceVersion"] and metadata["uid"])
            self.assertNotIn("deletionTimestamp", metadata)
            if key in ("workload", "game", "checker"):
                self.assertEqual(metadata["labels"], self.labels)
        self.assertEqual(responses["inventory"]["data"], {"reservations.json": self.inventory})
        self.check_status(responses["registration"])
        self.check_workload(responses["workload"])
        self.check_services(responses)
        self.check_relay(responses["origin"], responses["slices"])

    def test_prepared_workload_and_relay_match_the_same_slot(self):
        self.assertEqual((self.slot["ipv4"], self.slot["port"]), ("192.0.2.3", 35769))
        self.check_snapshot(self.responses)

    def test_reservation_worker_output_is_not_prepared(self):
        record = self.responses["registration"]
        record["status"].update(stage="prepare_resources", resourcesPrepared=False)
        with self.assertRaises(AssertionError):
            self.check_snapshot(self.responses)

    def test_detects_drift_in_the_shared_example(self):
        for path, value in (
            (("registration", "status", "routeRevision"), "previous"),
            (("workload", "spec", "selector", "matchLabels", UID_LABEL), "other"),
            (("game", "spec", "ports", 0, "targetPort"), 8777),
            (("checker", "spec", "type"), "NodePort"),
            (("origin", "spec", "ports", 0, "targetPort"), 18777),
            (("slices", "items", 0, "metadata", "ownerReferences", 0, "uid"), "stale"),
            (("slices", "items", 0, "endpoints", 0, "conditions", "ready"), False),
        ):
            with self.subTest(path=path):
                changed = deepcopy(self.responses)
                parent = changed
                for part in path[:-1]:
                    parent = parent[part]
                parent[path[-1]] = value
                with self.assertRaises(AssertionError):
                    self.check_snapshot(changed)


if __name__ == "__main__":
    unittest.main()
