import importlib.util
import tempfile
import unittest
from pathlib import Path


REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "deploy/k3s/overlays/single-node-playit/configure-game.py"
SPEC = importlib.util.spec_from_file_location("configure_playit_game", SCRIPT)
CONFIGURE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CONFIGURE)


class ConfigurePlayitGameTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.directory = Path(folder.name) / "Config/WindowsServer"
        self.engine = self.directory / "Engine.ini"
        self.server = self.directory / "AstroServerSettings.ini"

    def test_initializes_public_endpoint_in_the_correct_sections(self):
        CONFIGURE.configure(self.directory, "192.0.2.55", 35769)
        self.assertEqual(self.engine.read_text(), "[URL]\nPort=35769\n")
        self.assertEqual(self.server.read_text(), "[/Script/Astro.AstroServerSettings]\nPublicIP=192.0.2.55\n")
        self.assertEqual(self.engine.stat().st_mode & 0o777, 0o660)

    def test_rcon_generated_once_for_private_volume(self):
        CONFIGURE.configure(self.directory, "192.0.2.55", 35769, initialize_rcon=True)
        before = self.server.read_text()
        self.assertRegex(before, "ConsolePassword=[0-9a-f]{48}")
        self.assertIn("ConsolePort=1234", before)
        CONFIGURE.configure(self.directory, "192.0.2.55", 35769, initialize_rcon=True)
        self.assertEqual(self.server.read_text(), before)

    def test_preserves_world_properties_and_other_sections_across_restart(self):
        self.directory.mkdir(parents=True)
        self.engine.write_text("[Unrelated]\nPort=1234\n\n[url]\n; note\n Port = 8777\nOther=1\n")
        before = "[Other]\nPublicIP=192.0.2.60\n\n[/Script/Astro.AstroServerSettings]\n"
        private = "OwnerName=Player\nServerPassword=synthetic\nActiveSaveFileDescriptiveName=SAVE_3\n"
        self.server.write_text(before + private + "PublicIP=192.0.2.61\n")
        self.server.chmod(0o640)
        CONFIGURE.configure(self.directory, "192.0.2.55", 35769)
        self.assertEqual(self.engine.read_text(), "[Unrelated]\nPort=1234\n\n[url]\n; note\n Port=35769\nOther=1\n")
        self.assertEqual(self.server.read_text(), before + private + "PublicIP=192.0.2.55\n")
        self.assertEqual(self.server.stat().st_mode & 0o777, 0o640)
        inode = self.engine.stat().st_ino
        CONFIGURE.configure(self.directory, "192.0.2.55", 35769)
        self.assertEqual(self.engine.stat().st_ino, inode)

    def test_preserves_utf16_bom_and_crlf_and_updates_repeated_values(self):
        self.directory.mkdir(parents=True)
        self.engine.write_bytes("[URL]\r\nPort=8777\r\nPort=7777\r\n[Other]\r\nKeep=1\r\n".encode("utf-16"))
        CONFIGURE.configure(self.directory, "192.0.2.55", 35769)
        self.assertEqual(self.engine.read_bytes(), "[URL]\r\nPort=35769\r\nPort=35769\r\n[Other]\r\nKeep=1\r\n".encode("utf-16"))

    def test_rejects_symlink_without_modifying_either_game_file(self):
        self.directory.mkdir(parents=True)
        untouched = self.directory.parent / "elsewhere.ini"
        untouched.write_text("unchanged")
        self.server.symlink_to(untouched)
        with self.assertRaises(ValueError):
            CONFIGURE.configure(self.directory, "192.0.2.55", 35769)
        self.assertFalse(self.engine.exists())
        self.assertEqual(untouched.read_text(), "unchanged")
