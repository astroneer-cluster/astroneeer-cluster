import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "configure-playit-secret.py"
SPEC = importlib.util.spec_from_file_location("playit_secret", SCRIPT)
BOOTSTRAP = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BOOTSTRAP)
SYNTHETIC_KEY = "b7" * 32


def completed(returncode=0, stdout=""):
    return subprocess.CompletedProcess([], returncode, stdout, "")


class PlayitSecretTest(unittest.TestCase):
    def test_create_sends_exact_secret_via_stdin_and_pins_context(self):
        with patch.object(BOOTSTRAP.subprocess, "run", side_effect=[completed(), completed()]) as run:
            self.assertTrue(BOOTSTRAP.configure("isolated", lambda: SYNTHETIC_KEY))
        args, kwargs = run.call_args
        self.assertEqual(args[0][:5], ["kubectl", "--context", "isolated", "-n", "astro-router"])
        self.assertEqual(args[0][-3:], ["create", "-f", "-"])
        self.assertNotIn(SYNTHETIC_KEY, " ".join(args[0]))
        self.assertEqual(json.loads(kwargs["input"]), {
            "apiVersion": "v1", "kind": "Secret", "type": "Opaque",
            "metadata": {"name": "playit-agent", "namespace": "astro-router"},
            "stringData": {"secret-key": SYNTHETIC_KEY},
        })

    def test_preserves_existing_secret_without_asking_for_input(self):
        existing = completed(stdout="secret/playit-agent\n")
        with patch.object(BOOTSTRAP.subprocess, "run", return_value=existing) as run:
            self.assertFalse(BOOTSTRAP.configure("isolated", lambda: self.fail("key requested")))
        run.assert_called_once()

    def test_conflicting_or_ambiguous_creation_rechecks_existing_secret(self):
        existing = completed(stdout="secret/playit-agent\n")
        for failure in (completed(returncode=1), subprocess.TimeoutExpired(["kubectl"], 15)):
            with patch.object(BOOTSTRAP.subprocess, "run", side_effect=[completed(), failure, existing]) as run:
                self.assertFalse(BOOTSTRAP.configure("isolated", lambda: SYNTHETIC_KEY))
            self.assertEqual(run.call_count, 3)

    def test_invalid_input_has_no_secret_in_exception_or_write(self):
        invalid = "invalid-credential-placeholder"
        with patch.object(BOOTSTRAP.subprocess, "run", return_value=completed()) as run:
            with self.assertRaises(ValueError) as error:
                BOOTSTRAP.configure("isolated", lambda: invalid)
        self.assertNotIn(invalid, str(error.exception))
        run.assert_called_once()

    def test_unattended_input_requires_a_private_regular_file(self):
        with tempfile.TemporaryDirectory() as temporary:
            target = Path(temporary) / "key"
            target.write_text(SYNTHETIC_KEY + "\n")
            os.chmod(target, 0o600)
            self.assertEqual(BOOTSTRAP.read_file(target).strip(), SYNTHETIC_KEY)
            os.chmod(target, 0o640)
            with self.assertRaises(ValueError):
                BOOTSTRAP.read_file(target)
            link = Path(temporary) / "link"
            link.symlink_to(target)
            with self.assertRaises(OSError):
                BOOTSTRAP.read_file(link)
