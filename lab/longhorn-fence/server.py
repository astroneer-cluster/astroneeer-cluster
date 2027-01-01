"""Private host authority for one disposable Longhorn relocation."""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import ssl
import sys
import threading

import fence
import provider


def parse(data):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("duplicate field")
        return result
    value = json.loads(data.decode(), object_pairs_hook=unique)
    if not isinstance(value, dict):
        raise ValueError("object required")
    return value


def report(problem):
    # Avoid logging request bodies, Kubernetes objects or credentials.
    label = str(problem) if isinstance(problem, fence.Hold) else type(problem).__name__
    if isinstance(problem, KeyError) and re.fullmatch(r"[a-zA-Z]{1,48}", str(problem.args[0])):
        label = "missing field " + problem.args[0]
    print("Holding:", label, file=sys.stderr, flush=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def body(self, maximum):
        lengths = self.headers.get_all("Content-Length", [])
        if ("Transfer-Encoding" in self.headers or len(lengths) != 1
                or not re.fullmatch("[0-9]{1,8}", lengths[0])):
            raise ValueError("invalid framing")
        length = int(lengths[0])
        if not 0 < length <= maximum:
            raise ValueError("invalid size")
        data = self.rfile.read(length)
        if len(data) != length:
            raise ValueError("incomplete body")
        return parse(data)

    def reply(self, status, value=None):
        data = json.dumps(value).encode() if value is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if status != 200:
            self.close_connection = True
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        # Kubernetes adds the admission request deadline as a timeout query.
        if not self.server.admission or not re.fullmatch(r"/admit(?:\?timeout=[0-9.]+(?:ms|s))?", self.path):
            return self.reply(403)
        try:
            review = self.body(3 * 1024 * 1024)
            request = review["request"]
            uid = request["uid"]
            if review["apiVersion"] != "admission.k8s.io/v1" or review["kind"] != "AdmissionReview":
                raise ValueError("unsupported review")
        except (ValueError, TypeError, KeyError, RecursionError):
            return self.reply(400)
        response = dict(uid=uid, allowed=False)
        try:
            self.server.authority.admit(request)
            response["allowed"] = True
        except Exception as problem:
            report(problem)
            response["status"] = dict(code=403, message="World attachment held by host authority")
        self.reply(200, dict(apiVersion="admission.k8s.io/v1", kind="AdmissionReview",
                             response=response))

    def control(self):
        authority = self.server.authority
        route = re.fullmatch(r"/v1/recovery/([a-z][a-z0-9-]{0,39})", self.path)
        if self.server.admission or not route:
            return self.reply(403)
        leaf = self.connection.getpeercert(binary_form=True)
        if hashlib.sha256(leaf).hexdigest() != authority.config["controller_sha256"]:
            return self.reply(403)
        try:
            if self.command == "GET":
                if "Transfer-Encoding" in self.headers or self.headers.get_all("Content-Length", ["0"]) != ["0"]:
                    raise ValueError("invalid GET body")
                body = None
            else:
                body = self.body(16384)
        except (ValueError, RecursionError):
            return self.reply(400)
        try:
            response = authority.recovery(route[1], body)
        except Exception as problem:
            report(problem)
            return self.reply(409 if isinstance(problem, provider.Conflict) else 503)
        self.reply(200, response)

    do_GET = do_PUT = control


class Server(ThreadingHTTPServer):
    def __init__(self, args, authority, admission):
        self.authority = authority
        self.admission = admission
        self.tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.tls.load_cert_chain(args.cert, args.key)
        if not admission:
            self.tls.load_verify_locations(cafile=args.ca)
            self.tls.verify_mode = ssl.CERT_REQUIRED
        super().__init__((args.bind, args.webhook_port if admission else args.port), Handler)

    def finish_request(self, request, address):
        request.settimeout(10)
        try:
            with self.tls.wrap_socket(request, server_side=True) as conn:
                super().finish_request(conn, address)
        except OSError:
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    init = commands.add_parser("init")
    init.add_argument("config", type=Path)
    serve = commands.add_parser("serve")
    for command in (init, serve, commands.add_parser("quarantine")):
        command.add_argument("state_dir", type=Path)
    serve.add_argument("--bind", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=9443)
    serve.add_argument("--webhook-port", type=int, default=9444)
    for flag in ("cert", "key", "ca"):
        serve.add_argument("--"+flag, required=True)
    args = parser.parse_args()
    root = args.state_dir.absolute()
    if args.action == "init":
        provider.initialize(parse(args.config.read_bytes()), root)
    elif args.action == "quarantine":
        provider.quarantine(root)
    else:
        authority = provider.Authority(root)
        with Server(args, authority, True) as webhook, Server(args, authority, False) as control:
            threading.Thread(target=webhook.serve_forever, daemon=True).start()
            print(f"Control {control.server_port}, webhook {webhook.server_port}", flush=True)
            control.serve_forever()


if __name__ == "__main__":
    main()
