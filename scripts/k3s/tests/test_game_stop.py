"""Run the K3s launcher stop hook against disposable Linux subprocesses."""

import hashlib
import importlib.util
import json
import os
import shutil
import signal
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "deploy/k3s/base/stop-game.py"


@unittest.skipUnless(hasattr(os, "pidfd_open") and hasattr(signal, "pidfd_send_signal"), "Linux pidfds")
class StopGame(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("stop_game", SCRIPT)
        self.hook = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.hook)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        (self.directory / "AstroTuxLauncher.py").write_text(
            "import signal, sys, time\n"
            "from pathlib import Path\n"
            "def stop(*_):\n"
            "    for _ in range(100):\n"
            "        if Path('release').exists(): break\n"
            "        time.sleep(.01)\n"
            "    sys.exit(0)\n"
            "signal.signal(signal.SIGINT, stop)\n"
            "print('ready', flush=True)\n"
            "signal.pause()\n"
        )

    def child(self, *args):
        child = subprocess.Popen(["python3", "AstroTuxLauncher.py", *args], cwd=self.directory,
                                 stdout=subprocess.PIPE, text=True)
        self.addCleanup(child.stdout.close)
        self.addCleanup(child.wait, 2)
        self.addCleanup(child.kill)
        self.assertEqual(child.stdout.readline(), "ready\n")
        return child

    def test_signals_only_exact_child_and_returns_before_shutdown(self):
        launcher = self.child("start")
        other = self.child("start", "--help")
        self.hook.stop(os.getpid())
        self.assertIsNone(launcher.poll())
        (self.directory / "release").touch()
        self.assertEqual(launcher.wait(2), 0)
        self.assertIsNone(other.poll())
        self.hook.stop(os.getpid())

    def test_no_launcher_or_wrong_parent(self):
        child = self.child("start")
        self.hook.stop(child.pid)
        self.assertIsNone(child.poll())

    def test_ambiguous_match_signals_neither_child(self):
        children = [self.child("start"), self.child("start")]
        with self.assertRaisesRegex(RuntimeError, "multiple"):
            self.hook.stop(os.getpid())
        self.assertTrue(all(c.poll() is None for c in children))


@unittest.skipUnless(shutil.which("kubectl"), "requires kubectl and PyYAML")
class RenderStop(unittest.TestCase):
    def check_spec(self, template, config):
        spec = template["spec"]["template"]["spec"]
        self.assertEqual(spec["terminationGracePeriodSeconds"], 120)
        self.assertFalse(spec.get("shareProcessNamespace", False))
        self.assertEqual(template["spec"]["persistentVolumeClaimRetentionPolicy"],
                         dict(whenScaled="Retain", whenDeleted="Retain"))
        stop, = [v for v in spec["volumes"] if v["name"] == "game-stop"]
        self.assertEqual(stop["configMap"]["name"], config)
        for container in spec["containers"] + spec["initContainers"]:
            if container["name"] == "game":
                self.assertEqual(container["lifecycle"], {
                    "preStop": {"exec": {"command": ["python3", "-B", "/etc/astro-stop/stop-game.py"]}}
                })
                self.assertIn(dict(name="game-stop", mountPath="/etc/astro-stop", readOnly=True),
                              container["volumeMounts"])
            else:
                self.assertNotIn("lifecycle", container)
                self.assertNotIn("game-stop", {v["name"] for v in container["volumeMounts"]})

    def test_game_only_hook_in_static_and_approved_profiles(self):
        import yaml

        text = SCRIPT.read_text()
        name = "astro-game-stop-" + hashlib.sha256(text.encode()).hexdigest()[:16]
        for profile in ("single-node", "multi-node", "single-node-playit-provisioning",
                        "single-node-direct-provisioning", "multi-node-direct-provisioning"):
            with self.subTest(profile=profile):
                path = ROOT / "deploy/k3s/overlays" / profile
                rendered = subprocess.check_output(["kubectl", "kustomize", path], text=True)
                objects = {(x["kind"], x["metadata"]["name"]): x for x in yaml.safe_load_all(rendered)}
                hook = objects["ConfigMap", name]
                self.assertTrue(hook["immutable"])
                self.assertEqual(hook["metadata"]["namespace"], "astro-servers")
                self.assertEqual(hook["data"], {"stop-game.py": text})
                for world in ("factory", "second"):
                    self.check_spec(objects["StatefulSet", world], name)
                if profile.endswith("-provisioning"):
                    template = json.loads((path / "template.json").read_text())
                    config = json.loads((path / "config.json").read_text())
                    self.assertEqual(template["revision"], config["provisioning"]["template_revision"])
                    self.check_spec(template["resources"][-1], name)
