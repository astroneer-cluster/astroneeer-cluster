"""Use the local test user's UID and group for disposable filesystem writes."""
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch

import steam_archive as archive
import steam_restore as steam


def example(extra=None):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:") as stream:
        for path, content in (("SaveGames", None), ("SaveGames/SAVE_1.savegame", b"world"),
                              ("Config", None), ("Config/WindowsServer", None),
                              ("Config/WindowsServer/AstroServerSettings.ini", b"ServerName=fixture\r\n")):
            entry = tarfile.TarInfo(path)
            entry.uid, entry.gid = archive.OWNER
            entry.mtime = 1728510660
            entry.mode = 0o2750 if content is None else 0o600
            if content is None:
                entry.type = tarfile.DIRTYPE
            entry.size = len(content or b"")
            stream.addfile(entry, io.BytesIO(content or b""))
        if extra:
            stream.addfile(extra)
    return data.getvalue()


class TransferTest(unittest.TestCase):
    @patch.object(archive, "OWNER", (os.getuid(), os.getgid()))
    def test_verify_after_remount(self):
        data = example()
        digest = archive.inspect(data)
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive.restore(root, data, digest)
            self.assertEqual(archive.readback(root), digest)
            self.assertRaises(ValueError, archive.restore, root, data, digest)
            saved = root / "SaveGames/SAVE_1.savegame"
            self.assertEqual(saved.read_bytes(), b"world")
            self.assertEqual(int(saved.stat().st_mtime), 1728510660)
            self.assertEqual(saved.stat().st_mode & 0o7777, 0o600)
            saved.chmod(0o640)
            self.assertNotEqual(archive.readback(root), digest)
            saved.chmod(0o600)
            saved.write_bytes(b"other")
            os.utime(saved, (1728510660, 1728510660))
            self.assertNotEqual(archive.readback(root), digest)

    def test_invalid_metadata_and_paths(self):
        for name, kind, mode, uid in [
            ("Config/../escape", tarfile.REGTYPE, 0o600, 1000),
            ("Config/..", tarfile.DIRTYPE, 0o700, 1000),
            ("/Config/escape", tarfile.REGTYPE, 0o600, 1000),
            ("SaveGames/SAVE_1.savegame", tarfile.REGTYPE, 0o600, 1000),
            ("Config/missing/entry", tarfile.REGTYPE, 0o600, 1000),
            ("Config/link", tarfile.SYMTYPE, 0o600, 1000),
            ("Config/link", tarfile.LNKTYPE, 0o600, 1000),
            ("Config/other", tarfile.REGTYPE, 0o600, 0),
            ("Config/other", tarfile.REGTYPE, 0o4600, 1000),
            ("Config/pipe", tarfile.FIFOTYPE, 0o600, 1000),
            ("Logs/log", tarfile.REGTYPE, 0o600, 1000),
        ]:
            with self.subTest(path=name):
                entry = tarfile.TarInfo(name)
                entry.type, entry.mode, entry.uid, entry.gid = kind, mode, uid, 1000
                self.assertRaises(ValueError, archive.inspect, example(entry))

    def test_bad_digest_never_writes(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            self.assertRaises(ValueError, archive.restore, root, example(), "0"*64)
            self.assertFalse(list(root.iterdir()))


class LifecycleTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.volume = ["pvc", "pv", "handle"]
        self.fresh = ["fresh-pvc", "fresh-pv", "fresh-handle"]
        self.identity = dict(owner="owner", cluster="test", source=self.volume,
                             endpoint="192.0.2.7:18777")
        self.point = dict(path="SaveGames/SAVE_1.savegame", sha=archive.sha(b"world"),
                          settings=archive.sha(b"ServerName=fixture\r\n"))
        self.enterContext(patch.multiple(steam, TAR=self.root/"save.tar", RECEIPT=self.root/"save.json",
                          RESTORED=self.root/"restore.json", LAUNCHED=self.root/"launch.json"))
        self.enterContext(patch.object(steam, "guard", return_value=self.identity))
        self.enterContext(patch.object(steam, "checkpoint", return_value=self.point))
        self.enterContext(patch.object(steam, "writer", return_value={"generation": 1}))
        self.capture = self.enterContext(patch.object(steam, "capture", return_value=example()))
        old = os.umask(0o077)
        self.addCleanup(os.umask, old)

    def test_offline_check_accepts_planned_stop_and_denies_active_writer(self):
        state = dict(phase="original", vm={"pid": 2000}, worlds={
            sid: dict(volume=dict(statefulset_uid="owner", pvc_uid="pvc", pv_uid="pv", handle="handle"))
            for sid in ("factory", "second")})
        self.enterContext(patch.object(steam.provider, "load", return_value=state))
        running = self.enterContext(patch.object(steam.machine, "still_running"))
        self.enterContext(patch.object(steam.backup, "binding", return_value=self.volume))
        hook = self.enterContext(patch.object(steam.backup, "run", return_value=b""))
        resources = dict(deployments=[dict(spec=dict(replicas=0))],
                         statefulsets=[dict(spec=dict(replicas=0))], pods=[], volumeattachments=[])
        resources["volumes.longhorn.io"] = [dict(metadata=dict(name="handle"), spec={},
                                                status=dict(state="detached"))]
        self.enterContext(patch.object(steam.provision, "get",
                          side_effect=lambda *args: dict(items=resources[args[-1]])))
        steam.offline(self.identity)
        running.assert_called_once_with(state["vm"])
        hook.return_value = b"lab-fence"
        self.assertRaises(ValueError, steam.offline, self.identity)
        hook.return_value = b""
        for key in ("pods", "volumeattachments", "statefulsets", "deployments"):
            resources[key].append(dict(metadata=dict(name="old"), spec=dict(replicas=1)))
            self.assertRaises(ValueError, steam.offline, self.identity)
            resources[key].pop()
        resources["volumes.longhorn.io"][0]["status"]["state"] = "attached"
        self.assertRaises(ValueError, steam.offline, self.identity)

    def test_unstable_or_changed_backup_refuses_before_creating_claim(self):
        self.assertRaises(ValueError, archive.inspect, example(),
                          dict(self.point, settings=archive.sha(b"")))
        self.assertRaises(ValueError, archive.inspect, example(),
                          dict(self.point, settings=archive.sha(b"other")))
        self.capture.side_effect = [example(), example().replace(b"world", b"other")]
        self.assertRaises(ValueError, steam.save, self.identity)
        self.assertFalse(steam.TAR.exists())
        self.capture.side_effect = None
        steam.save(self.identity)
        self.assertRaises(ValueError, steam.save, self.identity)
        self.assertRaises(ValueError, steam.load, dict(self.identity, endpoint="192.0.2.8:18777"))
        self.assertRaises(ValueError, steam.load, dict(self.identity, source=self.fresh))
        steam.TAR.write_bytes(b"damaged")
        with patch.object(steam.backup, "create") as create:
            self.assertRaises(ValueError, steam.restore, self.identity)
            create.assert_not_called()

    def test_restore_and_launch_are_separate(self):
        steam.save(self.identity)
        self.enterContext(patch.object(steam, "offline"))
        self.enterContext(patch.object(steam.backup, "check_target"))
        remove = self.enterContext(patch.object(steam, "remove_helper"))
        self.enterContext(patch.object(steam.backup, "binding", return_value=self.fresh))
        create = self.enterContext(patch.object(steam.backup, "create",
                                   side_effect=["fresh-pvc", "temporary", "new-service"]))
        run = self.enterContext(patch.object(steam.backup, "run",
                                return_value=b'{"metadata":{"uid":"new-pod"}}'))
        steam.restore(self.identity)
        self.assertEqual(create.call_count, 2)
        self.assertEqual(remove.call_args.args[1], "temporary")
        self.assertFalse(steam.LAUNCHED.exists())
        self.enterContext(patch.object(steam.provision, "ROOT", self.root))
        (self.root/"public.ip").write_text("192.0.2.7")
        self.enterContext(patch.object(steam.provision, "get",
                          return_value=dict(status=dict(state="detached"), spec={})))
        steam.launch(self.identity)
        self.assertEqual(create.call_args.args[2]["ports"][0]["nodePort"], 31777)
        self.assertEqual(json.loads(run.call_args.kwargs["data"])["kind"], "Pod")
        self.assertEqual(json.loads(steam.read(steam.LAUNCHED))["target"], self.fresh)

    def test_helper_cleanup_is_uid_bound(self):
        with patch.object(steam.provision, "k") as cli, patch.object(steam.backup, "run"):
            self.assertRaises(ValueError, steam.remove_helper, "factory-0", "uid")
            cli.assert_not_called()
            steam.remove_helper("restore-steam-42-a01b234c56", "uid")
            self.assertEqual(cli.call_args.args[:2], ("delete", "--raw"))
            self.assertEqual(json.loads(cli.call_args.kwargs["data"])["preconditions"], {"uid": "uid"})

    def test_checker_is_bound_to_fresh_game_and_save(self):
        local = dict(state="ready", udp_bound=True, rcon_responded=True, sample_age_ms=1000,
                     probe_started_at="2027-01-01T00:00:01Z")
        data = dict(server_id="factory", pod_uid="new", local=local, world=dict(name="SAVE_1"))
        started = "2027-01-01T00:00:00Z"
        steam.healthy(data, "new", started)
        for wrong in (dict(data, pod_uid="old"), dict(data, world=dict(name="other")),
                      dict(data, local=dict(local, sample_age_ms=30001)),
                      dict(data, local=dict(local, probe_started_at=started))):
            self.assertRaises(ValueError, steam.healthy, wrong, "new", started)

    def test_original_claim_is_never_reused(self):
        source = ["claim", "pv", "disk"]
        for target in (["claim", "pv2", "disk2"], ["claim2", "pv", "disk2"],
                       ["claim2", "pv2", "disk"]):
            self.assertRaises(ValueError, steam.independent, source, target, target[0])
        steam.independent(source, ["other", "pv2", "disk2"], "other")

    def test_expired_or_conflicting_writer_proof_is_refused(self):
        now = int(time.time())
        for when, evidence in ((now-20, None), (now+20, None), (now, {"unexpected": True})):
            proof = dict(observed_at=when, mount={"generation": 1}, evidence=evidence)
            with patch.object(steam.exercise, "authority", return_value=proof):
                self.assertRaises(ValueError, steam.original_mount)

    def test_real_game_uses_verified_claim_and_original_endpoint(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root/"public.ip").write_text("192.0.2.7")
            with patch.object(steam.provision, "ROOT", root):
                spec = steam.launcher("0"*64)
        self.assertEqual([container["name"] for container in spec["initContainers"]],
                         ["verify", "install"])
        self.assertNotIn("password", [v["name"] for v in spec["volumes"]])
        self.assertEqual([v["persistentVolumeClaim"]["claimName"] for v in spec["volumes"]
                          if "persistentVolumeClaim" in v], [steam.CLAIM])
        self.assertEqual(spec["securityContext"]["fsGroupChangePolicy"], "OnRootMismatch")
        game, checker = spec["containers"]
        self.assertEqual(game["image"], steam.provision.GAME)
        self.assertEqual(checker["name"], "checker")
        self.assertEqual({e["name"]:e["value"] for e in game["env"]}["ASTRO_PORT"], "18777")
        self.assertEqual(spec["restartPolicy"], "Never")


if __name__ == "__main__":
    unittest.main()
