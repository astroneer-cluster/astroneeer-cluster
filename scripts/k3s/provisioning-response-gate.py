"""Drop committed first-start replies for one disposable provisioning fixture."""

import argparse
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import ssl
from threading import Lock


UPSTREAM = "astro-router-control.astro-router.svc"
SERVER_ID = r"[a-z](?:[a-z0-9-]{0,28}[a-z0-9])?"
ROUTER_ID = r"router-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
FIXTURE_ID = r"provisioning-[a-z0-9](?:[a-z0-9-]{0,14}[a-z0-9])?"
FORWARDED_HEADERS = (
    "Content-Type", "Idempotency-Key", "X-Astro-Actor", "X-Astro-Permission", "X-Astro-Server-Id",
)
MAX_REQUEST = 512
MAX_RESPONSE = 64 * 1024


class ResponseGate(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(5)
        super().setup()

    def log_message(self, *args):
        pass

    def do_GET(self):
        if not re.fullmatch(rf"/(?:servers/{SERVER_ID}|operations/{ROUTER_ID})", self.path):
            self.send_error(404)
            return
        self.forward()

    def do_POST(self):
        if not re.fullmatch(rf"/servers/{SERVER_ID}/(?:start|stop)", self.path):
            self.send_error(404)
            return
        self.forward()

    def forward(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_error(400)
            return
        if "Transfer-Encoding" in self.headers or not 0 <= length <= MAX_REQUEST:
            self.send_error(400)
            return
        headers = {header: self.headers[header] for header in FORWARDED_HEADERS if header in self.headers}
        upstream = self.server.connect()
        try:
            payload = self.rfile.read(length) if length else None
            upstream.request(self.command, self.path, payload, headers)
            response = upstream.getresponse()
            body = response.read(MAX_RESPONSE + 1)
            if len(body) > MAX_RESPONSE:
                self.send_error(502)
                return
            expected_path = f"/servers/{self.server.fixture_id}/start"
            if self.command == "POST" and self.path == expected_path and response.status in (200, 202):
                if self.gate_response(response.status, body):
                    return
            self.send_response(response.status)
            self.send_header("Content-Length", str(len(body)))
            for name in ("Content-Type", "Location"):
                if response.getheader(name) is not None:
                    self.send_header(name, response.getheader(name))
            self.end_headers()
            self.wfile.write(body)
        except (OSError, http.client.HTTPException):
            self.close_connection = True
        finally:
            upstream.close()

    def gate_response(self, status, body):
        """Record only validated response metadata. The request key is never persisted."""
        try:
            receipt = json.loads(body)
            key = self.headers["Idempotency-Key"]
            if (
                not isinstance(key, str)
                or self.headers["X-Astro-Actor"] != "astro-provisioner"
                or receipt["server_id"] != self.server.fixture_id
                or receipt["action"] != "start"
                or not re.fullmatch(ROUTER_ID, receipt["operation_id"])
                or not re.fullmatch(r"sha256:[a-f0-9]{64}", receipt["route_revision"])
            ):
                self.close_connection = True
                return True
            with self.server.events_lock:
                released = (self.server.state_dir / "release").is_file()
                event = {
                    "decision": "forwarded" if released else "dropped",
                    "key_sha256": hashlib.sha256(key.encode("ascii")).hexdigest(),
                    "operation_id": receipt["operation_id"],
                    "registration_uid": receipt["registration_uid"],
                    "route_revision": receipt["route_revision"],
                    "server_id": receipt["server_id"],
                    "status": status,
                }
                with (self.server.state_dir / "events.jsonl").open("a", encoding="utf-8") as log:
                    log.write(json.dumps(event, sort_keys=True) + "\n")
            self.close_connection = not released
            return not released
        except (KeyError, OSError, TypeError, ValueError):
            self.close_connection = True
            return True


def make_server(address, fixture_id, state_dir, connect):
    server = ThreadingHTTPServer(address, ResponseGate)
    server.fixture_id = fixture_id
    server.state_dir = state_dir
    server.connect = connect
    server.events_lock = Lock()
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", required=True)
    parser.add_argument("--tls-dir", type=Path, required=True)
    parser.add_argument("--state-dir", type=Path, required=True)
    args = parser.parse_args()
    if not re.fullmatch(FIXTURE_ID, args.server):
        parser.error("Use a disposable provisioning fixture ID")
    args.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    if any((args.state_dir / name).exists() for name in ("release", "events.jsonl")):
        parser.error("Use fresh response gate state")
    tls = args.tls_dir
    downstream = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH, cafile=str(tls / "client-ca.crt"))
    downstream.load_cert_chain(tls / "tls.crt", tls / "tls.key")
    downstream.verify_mode = ssl.CERT_REQUIRED
    upstream = ssl.create_default_context(cafile=str(tls / "ca.crt"))
    upstream.load_cert_chain(tls / "client.crt", tls / "client.key")

    def connect():
        return http.client.HTTPSConnection(UPSTREAM, 8443, timeout=2.5, context=upstream)

    with make_server(("0.0.0.0", 8443), args.server, args.state_dir, connect) as server:
        server.socket = downstream.wrap_socket(server.socket, server_side=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
