"""Verify the public HTTPS status path for the static two-server deployment."""

import argparse
import http.client
import json
import socket
import ssl
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, help="Ingress DNS name and TLS identity")
    parser.add_argument("--address", help="Optional connection address for a local port forward")
    parser.add_argument("--port", type=int, default=443)
    parser.add_argument("--ca", help="Ingress CA bundle, defaults to the system trust store")
    parser.add_argument("--operator", type=Path, required=True, help="Operator token file")
    parser.add_argument("--viewer", type=Path, required=True, help="Factory viewer token file")
    parser.add_argument("--second-unavailable", action="store_true",
                        help="Expect the second checker to be unavailable")
    args = parser.parse_args()
    context = ssl.create_default_context(cafile=args.ca)
    operator = args.operator.read_text().strip()
    viewer = args.viewer.read_text().strip()
    if not operator or not viewer or operator == viewer:
        parser.error("Supply separate, nonempty operator and viewer token files")

    def check(server, expected, token=None, **headers):
        if token:
            headers["Authorization"] = "Bearer " + token
        client = http.client.HTTPSConnection(args.host, args.port, context=context, timeout=8)
        try:
            with socket.create_connection((args.address or args.host, args.port), timeout=8) as sock:
                client.sock = context.wrap_socket(sock, server_hostname=args.host)
                client.request("GET", f"/api/{server}/status", headers=headers)
                response = client.getresponse()
                if response.status != expected:
                    raise SystemExit(f"{server} returned HTTP {response.status}, expected {expected}")
                if response.getheader("Cache-Control") != "no-store":
                    raise SystemExit(f"{server} response lacks the API cache policy")
                if expected == 200 and json.load(response).get("server_id") != server:
                    raise SystemExit(f"Incorrect server identity for {server}")
        finally:
            client.close()

    check("factory", 401)
    check("factory", 200, viewer)
    check("second", 403, viewer, **{"X-Astro-Actor": "operator", "X-Astro-Permission": "operate"})
    check("unregistered", 404, operator)
    check("second", 503 if args.second_unavailable else 200, operator)
    check("factory", 200, operator)
    print("HTTPS authentication, grants and server isolation verified.")


if __name__ == "__main__":
    main()
