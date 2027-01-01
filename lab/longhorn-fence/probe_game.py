"""Disposable UDP/RCON test peer. Writes only to a test claim."""
import json
import os
from pathlib import Path
import secrets
import selectors
import socket
import time

world = Path("/astrotux/AstroneerServer/Astro/Saved")
sid = os.environ["SERVER_ID"]
port = int(os.environ["GAME_PORT"])
config = world / "Config/WindowsServer"
config.mkdir(parents=True, exist_ok=True)
marker = world / "marker"
if not marker.exists():
    marker.write_text(secrets.token_hex(32))
    (config / "Engine.ini").write_text(f"[URL]\nPort={port}\n")
    (config / "AstroServerSettings.ini").write_text(
        "[/Script/Astro.AstroServerSettings]\nConsolePassword=" + secrets.token_hex(24) + "\n")
    os.sync()
password = (config / "AstroServerSettings.ini").read_text().split("ConsolePassword=")[1].strip()
with (world / "writers").open("a") as output:
    output.write(os.environ["POD_UID"] + "\n")
    output.flush()
    os.fsync(output.fileno())

udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
udp.bind(("0.0.0.0", port))
rcon = socket.socket()
rcon.bind(("127.0.0.1", 1234))
rcon.listen()
poll = selectors.DefaultSelector()
poll.register(udp, selectors.EVENT_READ)
poll.register(rcon, selectors.EVENT_READ)
replies = {
    b"DSServerStatistics": dict(build="lab", serverName=sid, saveGameName="SAVE_1"),
    b"DSListGames": dict(activeSaveName="SAVE_1", gameList=[]),
    b"DSListPlayers": dict(playerInfo=[]),
}
while True:
    for event, _ in poll.select(1):
        if event.fileobj is udp:
            message, peer = udp.recvfrom(256)
            if message == b"probe":
                udp.sendto(sid.encode(), peer)
        else:
            conn, _ = rcon.accept()
            with conn:
                conn.settimeout(2)
                try:
                    with conn.makefile("rb") as stream:
                        if stream.readline(256).strip() != password.encode():
                            continue
                        for request in stream:
                            body = replies.get(request.strip())
                            if body is None:
                                break
                            conn.sendall(json.dumps(body).encode() + b"\n")
                except (TimeoutError, ConnectionError):
                    pass
