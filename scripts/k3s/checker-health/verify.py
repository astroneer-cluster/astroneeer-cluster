"""Exercise the two release binaries with loopback UDP, RCON and ephemeral mTLS."""

import http.client
import json
import os
import secrets
import socket
import socketserver
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from contextlib import chdir
from datetime import UTC, datetime, timedelta
from pathlib import Path


HOST = "factory-checker.astro-servers.svc"
POD_UID = "be86c43a-1467-4923-a711-69f31c6cfd80"
PASSWORD = secrets.token_hex()


def openssl(*args):
    subprocess.run(["openssl", *args], check=True, timeout=10)


def certificates():
    for name in ("server-ca", "client-ca"):
        openssl(
            "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
            "-nodes", "-days", "1", "-subj", f"/CN={name}",
            "-addext", "basicConstraints=critical,CA:TRUE",
            "-keyout", f"{name}.key", "-out", f"{name}.crt",
        )
    for name, ca, usage in (
        ("checker", "server-ca", f"serverAuth\nsubjectAltName=DNS:{HOST}"),
        ("router", "client-ca", "clientAuth"),
        ("other", "server-ca", "clientAuth"),
    ):
        openssl(
            "req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
            "-nodes", "-subj", f"/CN={name}", "-keyout", f"{name}.key", "-out", f"{name}.csr",
        )
        Path("extensions").write_text(f"basicConstraints=CA:FALSE\nextendedKeyUsage={usage}\n")
        openssl(
            "x509", "-req", "-in", f"{name}.csr", "-CA", f"{ca}.crt", "-CAkey", f"{ca}.key",
            "-CAcreateserial", "-days", "1", "-extfile", "extensions", "-out", f"{name}.crt",
        )


class Rcon(socketserver.StreamRequestHandler):
    def handle(self):
        if self.rfile.readline().strip() != PASSWORD.encode():
            return
        replies = {
            b"DSServerStatistics": {"build": "mock", "serverName": "Factory", "saveGameName": "Moon"},
            b"DSListPlayers": {"playerInfo": []},
            b"DSListGames": {"activeSaveName": "Moon", "gameList": []},
        }
        for line in self.rfile:
            command = line.strip()
            if command == b"DSSetDenyUnlisted true":
                # Leave the requested state unconfirmed while the next health probe runs.
                return
            self.wfile.write(json.dumps(replies[command]).encode())


def request(connection, method, path, **kwargs):
    try:
        connection.request(method, path, **kwargs)
        response = connection.getresponse()
        return response.status, response.headers, response.read()
    finally:
        connection.close()


def https(method="GET", path="/status", identity="router"):
    context = ssl.create_default_context(cafile="server-ca.crt")
    if identity:
        context.load_cert_chain(f"{identity}.crt", f"{identity}.key")
    connection = http.client.HTTPSConnection(HOST, 8443, context=context, timeout=3)
    return request(connection, method, path)


def unix(method, path, **kwargs):
    connection = http.client.HTTPConnection("localhost")
    connection.sock = socket.socket(socket.AF_UNIX)
    connection.sock.settimeout(3)
    connection.sock.connect("checker.sock")
    return request(connection, method, path, **kwargs)


class CheckerHealth(unittest.TestCase):
    def setUp(self):
        work = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(chdir(work))
        certificates()
        Path("Engine.ini").write_text("[URL]\nPort=8777\n")
        Path("AstroServerSettings.ini").write_text(
            f"[/Script/Astro.AstroServerSettings]\nConsolePassword={PASSWORD}\n"
        )
        self.checker = subprocess.Popen(
            ["astro-checker", "serve"],
            env=dict(
                os.environ,
                CHECKER_SERVER_ID="factory", CHECKER_POD_UID=POD_UID,
                CHECKER_POLL_SECS="1", CHECKER_CONFIG_DIR=work,
                CHECKER_SOCKET=f"{work}/checker.sock", CHECKER_STATE_DIR=work,
                CHECKER_HEALTH_LISTEN="127.0.0.1:8443",
                CHECKER_HEALTH_TLS_CERT_FILE="checker.crt",
                CHECKER_HEALTH_TLS_KEY_FILE="checker.key",
                CHECKER_HEALTH_CLIENT_CA_FILE="client-ca.crt",
            ),
        )
        self.addCleanup(self.checker.wait, timeout=5)
        self.addCleanup(self.checker.terminate)

    def status(self):
        code, headers, body = https()
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        return json.loads(body)

    def wait_for(self, description, predicate):
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            self.assertIsNone(self.checker.poll(), "checker exited")
            try:
                sample = self.status()
                if predicate(sample):
                    return sample
            except ConnectionRefusedError:
                pass
            time.sleep(0.05)
        self.fail(f"timed out waiting for {description}")

    def router(self, start, *, uid=POD_UID, ca="server-ca.crt", expected="not ready"):
        result = subprocess.run(
            ["astro-router", "check-readiness", "factory", uid, start],
            env=dict(
                os.environ,
                ROUTER_CHECKER_SERVER_CA_FILE=ca,
                ROUTER_CHECKER_CLIENT_CERT_FILE="router.crt",
                ROUTER_CHECKER_CLIENT_KEY_FILE="router.key",
            ),
            text=True, capture_output=True, timeout=5,
        )
        self.assertEqual(result.returncode, 0 if expected == "ready" else 1, result.stderr)
        self.assertEqual(result.stdout.strip(), expected, result.stderr)
        if not expected:
            self.assertIn("checker request failed", result.stderr)

    def test_health(self):
        start = datetime.now(UTC).isoformat()
        self.wait_for("startup status", lambda s: s["local"]["state"] == "starting")
        self.router(start)
        for identity in (None, "other"):
            with self.assertRaises((ssl.SSLError, ConnectionResetError, http.client.RemoteDisconnected)):
                https(identity=identity)
        self.assertEqual(https("POST", "/actions")[0], 404)
        self.assertEqual(https("GET", "/players")[0], 404)
        self.assertEqual(https("HEAD", "/status")[0], 405)

        udp = self.enterContext(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
        udp.bind(("127.0.0.1", 8777))
        server = self.enterContext(socketserver.ThreadingTCPServer(("127.0.0.1", 1234), Rcon))
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        sample = self.wait_for("ready status", lambda s: s["local"]["state"] == "ready")
        self.assertEqual(set(sample), {"server_id", "pod_uid", "local", "world"})
        self.assertEqual(sample["world"], {"name": "Moon"})
        self.router(start, expected="ready")
        self.router(start, ca="client-ca.crt", expected="")
        self.router(start, uid="940ad613-7251-46e7-9a43-1285544d78b3")
        # Simulate a new game start after any sample the bounded CLI call can see.
        self.router((datetime.now(UTC) + timedelta(seconds=10)).isoformat())

        self.assertEqual(unix("GET", "/readyz")[0], 200)
        code, _, body = unix(
            "POST", "/actions", body='{"type":"set_whitelist","enabled":true}',
            headers={"Content-Type": "application/json", "Idempotency-Key": "slow-operation"},
        )
        self.assertEqual(code, 202)
        operation = "/operations/" + json.loads(body)["operation_id"]
        self.wait_for("RCON dispatch", lambda _: json.loads(unix("GET", operation)[2])["state"] == "sent")
        before = self.status()["local"]["probe_started_at"]
        self.wait_for("a new sample", lambda s: s["local"]["probe_started_at"] != before)
        self.assertEqual(json.loads(unix("GET", operation)[2])["state"], "sent")


if __name__ == "__main__":
    unittest.main(verbosity=2)
