"""Verify the public HTTPS status path for the static two-server deployment."""

import argparse

from management_client import Management, add_credentials


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    add_credentials(parser)
    parser.add_argument("--address", help="Optional connection address for a local port forward")
    parser.add_argument("--port", type=int, default=443)
    parser.add_argument("--second-unavailable", action="store_true",
                        help="Expect the second checker to be unavailable")
    args = parser.parse_args()
    client = Management(args, args.address, args.port)

    def check(server, expected, token=None, **headers):
        result = client.request("GET", f"/api/{server}/status", expected, token, **headers)
        if expected == 200 and result[0].get("server_id") != server:
            raise SystemExit(f"Incorrect server identity for {server}")

    check("factory", 401)
    check("factory", 200, client.viewer)
    check("second", 403, client.viewer, **{"X-Astro-Actor": "operator", "X-Astro-Permission": "operate"})
    check("unregistered", 404, client.operator)
    check("second", 503 if args.second_unavailable else 200, client.operator)
    check("factory", 200, client.operator)
    print("HTTPS authentication, grants and server isolation verified.")


if __name__ == "__main__":
    main()
