import json
import os
import shutil
import pty
import select
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


INSTALLER = Path(__file__).resolve().parents[1] / "install.py"
MANIFEST = Path("cluster/deploy/k3s/overlays/single-node/kustomization.yaml")


PLAYIT = ("--ingress", "playit", "--public-ip", "192.0.2.55",
          "--public-port", "35769", "--origin-ip", "10.43.0.77")
SITE = Path("cluster/deploy/k3s/overlays/site")


class InstallationHome(unittest.TestCase):
    def setUp(self):
        self.sandbox = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.home = self.sandbox / "user"
        self.home.mkdir()
        self.env = dict(os.environ, HOME=str(self.home))
        self.env.pop("ASTRONEER_HOME", None)

    def run_install(self, *arguments):
        return subprocess.run(
            [sys.executable, INSTALLER, *arguments],
            cwd=self.sandbox,
            env=self.env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=10,
        )

    def run_interactive(self, answer):
        terminal, stdin = pty.openpty()
        try:
            with subprocess.Popen(
                [sys.executable, INSTALLER],
                cwd=self.sandbox,
                env=self.env,
                stdin=stdin,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
            ) as installer:
                readable, _, _ = select.select([installer.stdout], [], [], 5)
                if not readable:
                    installer.kill()
                    self.fail("installer did not prompt")
                prompt = os.read(installer.stdout.fileno(), 1024)
                os.write(terminal, answer.encode() + b"\n")
                output, _ = installer.communicate(timeout=10)
            self.assertEqual(installer.returncode, 0, (prompt + output).decode())
            self.assertIn(b"Installation home", prompt)
        finally:
            os.close(stdin)
            os.close(terminal)

    def test_unattended_default_is_hidden_and_private(self):
        result = self.run_install()
        location = self.home / ".astroneer"
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((location / MANIFEST).is_file())
        self.assertEqual(stat.S_IMODE(location.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((location / "cluster").stat().st_mode), 0o700)

    def test_blank_prompt_uses_default_and_custom_prompt_expands_home(self):
        self.run_interactive("")
        self.assertTrue((self.home / ".astroneer" / MANIFEST).is_file())
        self.run_interactive("~/Astroneer Cluster")
        self.assertTrue((self.home / "Astroneer Cluster" / MANIFEST).is_file())

    def test_argument_overrides_environment_and_relative_paths_work(self):
        self.env["ASTRONEER_HOME"] = str(self.sandbox / "environment")
        result = self.run_install("--home", "site configuration")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.sandbox / "site configuration" / MANIFEST).is_file())
        self.assertFalse((self.sandbox / "environment").exists())
        result = self.run_install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.sandbox / "environment" / MANIFEST).is_file())

    def test_retry_preserves_local_changes_and_ignores_abandoned_staging(self):
        location = self.home / ".astroneer"
        (location / ".install-interrupted").mkdir(parents=True)
        self.assertEqual(self.run_install().returncode, 0)
        manifest = location / MANIFEST
        manifest.write_text("# site-managed\n")
        self.assertEqual(self.run_install().returncode, 0)
        self.assertEqual(manifest.read_text(), "# site-managed\n")

    def test_playit_requires_complete_valid_site_and_rejects_direct_options(self):
        for args in (PLAYIT[:2], PLAYIT[:-2], PLAYIT[2:], PLAYIT + ("--public-port", "65536"),
                     PLAYIT + ("--public-port", "0"), PLAYIT + ("--public-port", "18778"), PLAYIT + ("--public-port", "1_2"),
                     PLAYIT + ("--public-ip", "127.0.0.1"), PLAYIT + ("--public-ip", "192.0.2.2", "--public-port", "8777"),
                     PLAYIT + ("--public-ip", "001.2.3.4"), PLAYIT + ("--origin-ip", "8.8.8.8")):
            with self.subTest(args=args):
                self.assertNotEqual(self.run_install(*args).returncode, 0)
                self.assertFalse((self.home / ".astroneer").exists())

    def test_retry_preserves_site_and_rejects_conflicts(self):
        first = self.run_install(*PLAYIT)
        self.assertEqual(first.returncode, 0, first.stderr)
        site = self.home / ".astroneer" / SITE
        self.assertIn(str(site), first.stdout)
        manifest = site / "kustomization.yaml"
        manifest.write_text("# site managed")
        self.assertEqual(self.run_install(*PLAYIT).returncode, 0)
        self.assertNotEqual(self.run_install(*PLAYIT, "--public-port", "35768").returncode, 0)
        self.assertNotEqual(self.run_install("--ingress", "direct").returncode, 0)
        self.assertEqual(manifest.read_text(), "# site managed")

    def test_direct_remains_default_and_has_no_site_configuration(self):
        self.assertEqual(self.run_install("--ingress", "direct").returncode, 0)
        self.assertFalse((self.home / ".astroneer" / SITE).exists())
        self.assertNotEqual(self.run_install(*PLAYIT).returncode, 0)

    @unittest.skipUnless(shutil.which("kubectl"), "requires kubectl and PyYAML")
    def test_render_private_pilot(self):
        import yaml
        self.env["SECRET_KEY"] = "fake-credential-for-test"
        install = self.run_install(*PLAYIT)
        self.assertEqual(install.returncode, 0, install.stderr)
        site = self.home / ".astroneer" / SITE

        def render(directory):
            text = subprocess.check_output(["kubectl", "kustomize", directory], text=True)
            self.assertNotIn(self.env["SECRET_KEY"], text + install.stdout + install.stderr)
            return {(r["kind"], r["metadata"]["name"]): r for r in yaml.safe_load_all(text)}

        private = render(site.parent / "single-node-lifecycle-relay")
        self.assertNotIn(("Deployment", "playit-agent"), private)
        pilot = render(site)
        self.assertFalse(any(kind == "Secret" for kind, _ in pilot))
        deployment = pilot["Deployment", "playit-agent"]
        self.assertEqual(deployment["metadata"]["namespace"], "astro-router")
        spec = deployment["spec"]
        self.assertEqual(spec["replicas"], 1)
        self.assertEqual(spec["strategy"]["type"], "Recreate")
        pod = spec["template"]["spec"]
        self.assertFalse(pod["automountServiceAccountToken"])
        self.assertEqual(pod["serviceAccountName"], "playit-agent")
        self.assertFalse(pilot["ServiceAccount", "playit-agent"]["automountServiceAccountToken"])
        agent, = pod["containers"]
        self.assertIn("@sha256:", agent["image"])
        self.assertNotIn("env", agent)
        self.assertEqual(agent["command"], ["/usr/local/bin/playitd"])
        self.assertIn("--secret-path=/etc/playit/secret-key", agent["args"])
        secret, = [v["secret"] for v in pod["volumes"] if "secret" in v]
        self.assertEqual(secret["secretName"], "playit-agent")
        self.assertEqual(secret["items"], [{"key": "secret-key", "path": "secret-key"}])
        origin = pilot["Service", "factory-relay"]["spec"]
        self.assertEqual(origin["clusterIP"], "10.43.0.77")
        self.assertEqual(origin["ports"], [{"name": "game", "protocol": "UDP", "port": 35769, "targetPort": "factory"}])
        relay = pilot["Deployment", "astro-router-relay"]["spec"]["template"]["spec"]["containers"][0]
        self.assertEqual([(p["name"], p["containerPort"]) for p in relay["ports"]],
                         [("factory", 35769), ("second", 18778)])
        self.assertEqual(pilot["Service", "factory-game"]["spec"]["ports"][0]["port"], 35769)
        ingress, = pilot["NetworkPolicy", "relay-from-playit"]["spec"]["ingress"]
        self.assertEqual(ingress["ports"], [{"port": "factory", "protocol": "UDP"}])
        self.assertEqual(ingress["from"][0]["podSelector"], spec["selector"])
        game = pilot["StatefulSet", "factory"]["spec"]
        self.assertEqual(game["replicas"], 0)
        storage, updater = game["template"]["spec"]["initContainers"]
        self.assertEqual(storage["name"], "initialize-storage")
        self.assertEqual(updater["command"], ["python3", "/config/configure-game.py"])
        self.assertEqual(updater["env"], [{"name": "PUBLIC_IP", "value": "192.0.2.55"},
                                         {"name": "SERVER_PORT", "value": "35769"}])
        self.assertEqual(updater["args"], ["--config-dir", "/saved/Config/WindowsServer",
                                          "--public-ip", "$(PUBLIC_IP)", "--public-port", "$(SERVER_PORT)"])
        self.assertIn({"name": "saved", "mountPath": "/saved", "subPath": "world"}, updater["volumeMounts"])
        config, = [r["data"] for (kind, name), r in pilot.items()
                   if kind == "ConfigMap" and name.startswith("playit-game-config-")]
        self.assertIn("configure-game.py", config)
        self.assertIn("CheckNetwork = false", config["launcher.toml"])
        self.assertIn("OverwritePublicIP = false", config["launcher.toml"])
        container, = [c for c in game["template"]["spec"]["containers"] if c["name"] == "game"]
        self.assertEqual(container["env"], [{"name": "CREATE_LAUNCHER_CONFIG", "value": "false"}])
        self.assertIn("cp /config/launcher.toml /astrotux/launcher.toml", container["args"][0])
        self.assertEqual(updater["image"], container["image"])
        self.assertEqual(container["ports"], [{"name": "game", "protocol": "UDP", "containerPort": 35769}])
        self.assertEqual(pilot["Service", "factory-game"]["spec"]["ports"][0]["targetPort"], "game")
        self.assertEqual(pilot["NetworkPolicy", "game-ingress"]["spec"]["ingress"][1]["ports"],
                         [{"port": "game", "protocol": "UDP"}])
        self.assertEqual(pilot["StatefulSet", "second"], private["StatefulSet", "second"])
        registry, = [r for (kind, name), r in pilot.items()
                     if kind == "ConfigMap" and name.startswith("astro-router-registry-")]
        entries = json.loads(registry["data"]["registry.json"])["servers"]
        self.assertEqual(entries[0]["listener_port"], 35769)
        self.assertEqual(entries[0]["game_service_port"], 35769)
        self.assertNotIn("game_service_port", entries[1])
        self.assertEqual([s["endpoint"] for s in entries], ["192.0.2.55:35769", "192.0.2.2:8777"])

    def test_leaves_unrelated_destination_intact(self):
        location = self.home / ".astroneer" / "cluster"
        location.mkdir(parents=True)
        marker = location / "existing.txt"
        marker.write_text("keep")
        result = self.run_install()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(marker.read_text(), "keep")


if __name__ == "__main__":
    unittest.main()
