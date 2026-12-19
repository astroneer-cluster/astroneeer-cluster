import os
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
