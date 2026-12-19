"""Probe private relay Services backed by test games that echo 'server_id:' and payload."""

import argparse
import concurrent.futures
import secrets
import socket


def probe(destinations, blocked):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as client:
        client.settimeout(2)
        for server, address in destinations:
            payload = secrets.token_bytes(48)
            client.sendto(payload, address)
            expect_drop = server in blocked
            try:
                reply, source = client.recvfrom(1024)
            except TimeoutError:
                if expect_drop:
                    continue
                raise
            if expect_drop:
                raise RuntimeError(f"Unexpected UDP reply from {server}")
            if source != address or reply != server.encode() + b":" + payload:
                raise RuntimeError(f"Incorrect source or payload for {server} at {address}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--factory-down", action="store_true")
    mode.add_argument("--playit", action="store_true", help="expect factory only from a Playit-labeled Pod")
    parser.add_argument("--factory-port", type=int, default=8777, help="factory relay Service UDP port")
    parser.add_argument("--shared", help="Service DNS name for a shared test IP on 8777 and 8778")
    args = parser.parse_args()
    if not 1 <= args.factory_port <= 65535 or (args.shared and args.factory_port != 8777):
        parser.error("use a valid factory UDP port with separate Services")
    blocked = set()
    if args.playit:
        blocked.add("second")
    if args.factory_down:
        blocked.add("factory")
    destinations = []
    for server in ("factory", "second"):
        host = args.shared or f"{server}-relay.astro-router.svc"
        port = args.factory_port if server == "factory" else (8778 if args.shared else 8777)
        destinations.append((server, (socket.gethostbyname(host), port)))
    if not args.shared and destinations[0][1][0] == destinations[1][1][0]:
        raise SystemExit("Expected a distinct ingress IP for each server")
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as clients:
        checks = [clients.submit(probe, destinations, blocked) for _ in range(4)]
        for check in checks:
            check.result()
    print("Verified private UDP flow isolation, payloads and reply endpoints.")


if __name__ == "__main__":
    main()
