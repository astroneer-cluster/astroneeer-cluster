"""HTTPS client for deployment verification with file-backed test credentials."""

import http.client
import json
import socket
import ssl
from pathlib import Path


def add_credentials(parser):
    parser.add_argument("--host", required=True, help="Ingress DNS name and TLS identity")
    parser.add_argument("--ca", help="Ingress CA bundle, defaults to the system trust store")
    parser.add_argument("--operator", type=Path, required=True, help="Operator token file")
    parser.add_argument("--viewer", type=Path, required=True, help="Factory viewer token file")


class UnexpectedStatus(SystemExit):
    def __init__(self, path, status, expected):
        self.status = status
        super().__init__(f"{path} returned HTTP {status}, expected {expected}")


class Management:
    def __init__(self, args, address, port):
        self.host = args.host
        self.endpoint = address or args.host, port
        self.context = ssl.create_default_context(cafile=args.ca)
        self.operator = args.operator.read_text().strip()
        self.viewer = args.viewer.read_text().strip()
        if not self.operator or not self.viewer or self.operator == self.viewer:
            raise SystemExit("Supply separate, nonempty operator and viewer token files")

    def request(self, method, path, expected, token=None, body=None, **headers):
        if token:
            headers["Authorization"] = "Bearer " + token
        if body is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(body).encode()
        client = http.client.HTTPSConnection(self.host, self.endpoint[1], context=self.context, timeout=12)
        try:
            with socket.create_connection(self.endpoint, timeout=12) as sock:
                client.sock = self.context.wrap_socket(sock, server_hostname=self.host)
                client.request(method, path, body=body, headers=headers)
                response = client.getresponse()
                statuses = (expected,) if isinstance(expected, int) else expected
                if response.status not in statuses:
                    raise UnexpectedStatus(path, response.status, expected)
                if response.getheader("Cache-Control") != "no-store":
                    raise SystemExit(f"{path} response lacks the API cache policy")
                if response.status in (200, 202):
                    return json.load(response), response.getheader("Location")
        finally:
            client.close()
