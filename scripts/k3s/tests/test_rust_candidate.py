"""Exercise the offline render and compare it with both pinned storage profiles."""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
SCRIPT = Path("scripts/k3s/render-rust-candidate.py")
DIGEST = "sha256:" + "a" * 64
IMAGE = "ghcr.io/astroneer-cluster/astro-game-server@" + DIGEST


def render(profile, digest=DIGEST, root=ROOT):
    return subprocess.run([sys.executable, root / SCRIPT, profile, "--digest", digest],
                          capture_output=True, text=True, timeout=20)


@unittest.skipUnless(shutil.which("kubectl"), "requires kubectl and PyYAML")
class RustCandidate(unittest.TestCase):
    def test_only_game_initialization_and_shutdown_change(self):
        import yaml

        for profile in ("single-node", "multi-node"):
            with self.subTest(profile=profile):
                result = render(profile)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertNotIn("python", result.stdout.lower())
                self.assertNotIn("game-stop", result.stdout)
                original = subprocess.check_output(
                    ["kubectl", "kustomize", ROOT / "deploy/k3s/overlays" / profile])
                expected = [obj for obj in yaml.safe_load_all(original)
                            if not obj["metadata"]["name"].startswith("astro-game-stop-")]
                actual = list(yaml.safe_load_all(result.stdout))
                worlds = {"factory": "192.0.2.1", "second": "192.0.2.2"}
                for old, new in zip(expected, actual, strict=True):
                    if old["kind"] != "StatefulSet":
                        continue
                    ip = worlds.pop(old["metadata"]["name"])
                    pod = old["spec"]["template"]["spec"]
                    game, = [c for c in pod["containers"] if c["name"] == "game"]
                    game["image"] = IMAGE
                    del game["lifecycle"]
                    for items in (pod["volumes"], game["volumeMounts"]):
                        items.remove(next(v for v in items if v["name"] == "game-stop"))
                    init = new["spec"]["template"]["spec"]["initContainers"].pop()
                    self.assertEqual(init["name"], "configure-game")
                    self.assertEqual(init["image"], IMAGE)
                    self.assertEqual(init["command"] + init["args"], [
                        "/usr/local/bin/astro-game-launcher", "configure",
                        "--config-dir", "/saved/Config/WindowsServer", "--public-ip", ip,
                        "--public-port", "8777", "--initialize-rcon"])
                    self.assertEqual(init["volumeMounts"], [
                        dict(name="saved", mountPath="/saved", subPath="world")])
                    self.assertEqual(init["securityContext"], {
                        **pod["initContainers"][0]["securityContext"],
                        "readOnlyRootFilesystem": True, "runAsNonRoot": True})
                self.assertFalse(worlds)
                self.assertEqual(actual, expected)

    def test_invalid_inputs_emit_no_manifests(self):
        for profile, digest in [("single-node-direct-provisioning", DIGEST),
                                ("single-node", "latest"), ("multi-node", DIGEST[:-1])]:
            result = render(profile, digest)
            self.assertEqual(result.returncode, 2)
            self.assertIn("usage:", result.stderr)
            self.assertEqual(result.stdout, "")

    def test_registry_must_match_static_pair(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / SCRIPT).parent.mkdir(parents=True)
            shutil.copy(ROOT / SCRIPT, root / SCRIPT)
            shutil.copytree(ROOT / "deploy/k3s", root / "deploy/k3s")
            registry = root / "deploy/k3s/base/management/registry.json"
            data = json.loads(registry.read_text())
            data["servers"][1]["endpoint"] = "203.0.113.55:8777"
            registry.write_text(json.dumps(data))
            result = render("single-node", root=root)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("203.0.113.55", result.stdout)
            for endpoint in ("192.0.2.1:8777", "192.0.2.2:35769", "0.0.0.0:8777", None):
                data["servers"][1]["endpoint"] = endpoint
                registry.write_text(json.dumps(data))
                result = render("single-node", root=root)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
                self.assertNotIn("Traceback", result.stderr)
