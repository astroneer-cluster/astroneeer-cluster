"""Private mTLS adapter for the isolated world authority."""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import ssl

import authority


def parse_json(data):
    def unique(pairs):
        record = dict(pairs)
        if len(record) != len(pairs):
            raise ValueError("repeated field")
        return record

    parsed = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    if type(parsed) is not dict:
        raise ValueError("object required")
    return parsed


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass  # Never echo untrusted request details or contents.

    def _body(self, maximum):
        lengths = self.headers.get_all("Content-Length", [])
        if ("Transfer-Encoding" in self.headers or len(lengths) > 1
                or (self.command == "PUT" and not lengths)):
            raise ValueError("bad framing")
        length = int(authority.identifier(lengths[0], r"[0-9]{1,9}")) if lengths else 0
        if length > maximum:
            raise ValueError("body too large")
        data = self.rfile.read(length)
        if len(data) != length:
            raise ValueError("incomplete request")
        return data

    def _dispatch(self):
        peer = hashlib.sha256(self.connection.getpeercert(binary_form=True)).hexdigest()
        store = self.server.store
        control = re.fullmatch(rf"/v1/recovery/({authority.SERVER})", self.path)
        if control and self.command in ("GET", "PUT"):
            body = self._body(16384 if self.command == "PUT" else 0)
            request = parse_json(body) if self.command == "PUT" else None
            result = store.recovery(peer, control[1], request)
            return 200, "application/json", json.dumps(result).encode()
        world = re.fullmatch(rf"/v1/world/({authority.SERVER})/([1-9][0-9]{{0,18}})", self.path)
        if world:
            data = self._body(1024 * 1024 if self.command == "PUT" else 0)
            result = store.world(peer, world[1], int(world[2]), self.command, data)
            if result is not None:
                return 200, "application/octet-stream", result
            return 204, None, b""
        raise ValueError("invalid route")

    def _handle(self):
        try:
            status, content_type, data = self._dispatch()
        except (ValueError, RecursionError):
            return self._reject(400)
        except authority.Denied:
            return self._reject(403)
        except authority.Conflict:
            return self._reject(409)
        except authority.Unavailable:
            return self._reject(503)
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        if content_type:
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _reject(self, status):
        self.close_connection = True
        self.send_response(status)
        self.send_header("Connection", "close")
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    do_GET = do_PUT = do_POST = _handle


class LabServer(ThreadingHTTPServer):
    def __init__(self, address, store, cert, key, ca):
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.context.load_cert_chain(cert, key)
        self.context.load_verify_locations(cafile=ca)
        self.context.verify_mode = ssl.CERT_REQUIRED
        self.store = store
        super().__init__(address, Handler)

    def finish_request(self, request, address):
        request.settimeout(10)
        try:
            with self.context.wrap_socket(request, server_side=True) as tls:
                super().finish_request(tls, address)
        except (OSError, ssl.SSLError):
            # Failed handshake or interrupted connection. No recovery decisions
            # are inferred from the presence or absence of an HTTP response.
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for name in ("init", "enroll"):
        command = commands.add_parser(name)
        command.add_argument("database", type=Path)
        command.add_argument("config", type=Path)
    serve = commands.add_parser("serve")
    serve.add_argument("database", type=Path)
    serve.add_argument("--bind", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=9443)
    for name in ("cert", "key", "ca"):
        serve.add_argument("--" + name, required=True)
    args = parser.parse_args()
    if args.action == "serve":
        with LabServer((args.bind, args.port), authority.Store(args.database),
                       args.cert, args.key, args.ca) as service:
            print(f"Listening on {args.bind}:{service.server_port}", flush=True)
            service.serve_forever()
    else:
        callback = authority.initialize if args.action == "init" else authority.enroll
        callback(args.database, parse_json(args.config.read_bytes()))


if __name__ == "__main__":
    main()
