"""Render the optional maintenance patch against a staged Playit relay."""

import copy
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


PROFILE = Path(__file__).resolve().parents[3] / "deploy/k3s/overlays/single-node-playit-provisioning"
PATCH = PROFILE / "empty-world-relay-rollout.json"


@unittest.skipUnless(shutil.which("kubectl"), "requires kubectl and PyYAML")
class RelayRollout(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import yaml

        rendered = subprocess.check_output(["kubectl", "kustomize", PROFILE], text=True)
        cls.default, = (obj for obj in yaml.safe_load_all(rendered)
                        if obj["kind"] == "Deployment" and obj["metadata"]["name"] == "astro-router-relay")

    def setUp(self):
        self.relay = copy.deepcopy(self.default)
        self.relay["spec"]["replicas"] = 2
        self.container = self.relay["spec"]["template"]["spec"]["containers"][0]
        self.container["env"][0]["value"] = "true"
        self.container["readinessProbe"] = {"tcpSocket": {"port": 8446}, "periodSeconds": 2}

    def render(self):
        with tempfile.TemporaryDirectory() as temp:
            site = Path(temp)
            (site / "relay.json").write_text(json.dumps(self.relay))
            shutil.copyfile(PATCH, site / PATCH.name)
            (site / "kustomization.yaml").write_text(
                "resources: [relay.json]\n"
                "patches:\n"
                f"  - path: {PATCH.name}\n"
                "    target: {kind: Deployment, name: astro-router-relay, namespace: astro-router}\n"
            )
            return subprocess.run(["kubectl", "kustomize", site], text=True, capture_output=True)

    def test_only_opted_in_strategy_and_grace_change(self):
        import yaml

        default = self.default["spec"]
        self.assertEqual(default["replicas"], 1)
        self.assertEqual(default["strategy"], {"type": "Recreate"})
        self.assertNotIn("terminationGracePeriodSeconds", default["template"]["spec"])
        self.assertEqual(default["template"]["spec"]["containers"][0]["env"][0],
                         {"name": "ROUTER_DYNAMIC_ROUTES_ENABLED", "value": "false"})
        result = self.render()
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = self.relay["spec"]
        expected["strategy"] = {"type": "RollingUpdate", "rollingUpdate": {"maxUnavailable": 0, "maxSurge": 1}}
        expected["template"]["spec"]["terminationGracePeriodSeconds"] = 3
        self.assertEqual(yaml.safe_load(result.stdout), self.relay)

    def test_rejects_unprepared_sites(self):
        for field, key, value in (
            (self.relay["spec"], "replicas", 1),
            (self.container["env"][0], "value", "false"),
            (self.container["env"][0], "name", "ANOTHER_SWITCH"),
            (self.container["readinessProbe"]["tcpSocket"], "port", 8445),
        ):
            with self.subTest(key=key, value=value):
                old = field[key]
                field[key] = value
                self.assertNotEqual(self.render().returncode, 0)
                field[key] = old
        del self.container["readinessProbe"]
        self.assertNotEqual(self.render().returncode, 0)
