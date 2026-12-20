"""Minimal UDP and RCON game fixture for the isolated provisioning cluster."""

import configparser
import json
import socket
import socketserver
import threading
from pathlib import Path


DEFAULT_SAVED = Path("/astrotux/AstroneerServer/Astro/Saved")


def settings(saved):
    config = saved / "Config/WindowsServer"
    engine = configparser.ConfigParser(interpolation=None)
    server = configparser.ConfigParser(interpolation=None)
    with (config / "Engine.ini").open(encoding="utf-8-sig") as stream:
        engine.read_file(stream)
    with (config / "AstroServerSettings.ini").open(encoding="utf-8-sig") as stream:
        server.read_file(stream)
    rcon = server["/Script/Astro.AstroServerSettings"]
    return engine["URL"].getint("Port"), rcon.getint("ConsolePort", 1234), rcon["ConsolePassword"]


class GameRcon(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(5)
        if self.rfile.readline(4096).strip() != self.server.password:
            return
        world = self.server.world
        commands = {
            b"DSServerStatistics": {"build": "mock", "serverName": world, "saveGameName": world},
            b"DSListPlayers": {"playerInfo": []},
            b"DSListGames": {"activeSaveName": world, "gameList": []},
        }
        for line in iter(lambda: self.rfile.readline(4096), b""):
            command = commands.get(line.strip())
            if command is None:
                return
            self.wfile.write(json.dumps(command).encode())


def serve(saved, server_id):
    udp_port, rcon_port, password = settings(saved)
    if not password:
        raise ValueError("Fixture needs a provisioned RCON password")
    # Keep a fixture world identity on the claim so a newly mounted PVC is detectable.
    identity = saved / "mock-world.txt"
    try:
        with identity.open("x") as stream:
            stream.write(server_id)
    except FileExistsError:
        pass
    world = identity.read_text().strip()
    if world != server_id:
        raise RuntimeError("Fixture received another world's claim")

    with (socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp,
          socketserver.ThreadingTCPServer(("127.0.0.1", rcon_port), GameRcon) as rcon):
        udp.bind(("0.0.0.0", udp_port))
        rcon.daemon_threads = True
        rcon.password = password.encode()
        rcon.world = world
        threading.Thread(target=rcon.serve_forever, daemon=True).start()
        prefix = world.encode() + b":"
        while True:
            payload, client = udp.recvfrom(1024)
            udp.sendto(prefix + payload, client)


if __name__ == "__main__":
    serve(DEFAULT_SAVED, socket.gethostname().removesuffix("-0"))
