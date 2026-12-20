"""Apply the approved Playit endpoint to the game's persistent INI files."""

import argparse
import codecs
import os
import re
import secrets
import tempfile
from ipaddress import IPv4Address
from pathlib import Path


SECTION = re.compile(r"^\s*\[([^\[\]]+)\]\s*(?:[;#].*)?$")


def update_ini(contents, section, key, value, *, preserve=False):
    bom, encoding = b"", "utf-8"
    for marker, codec in ((codecs.BOM_UTF8, "utf-8"), (codecs.BOM_UTF16_LE, "utf-16-le"),
                          (codecs.BOM_UTF16_BE, "utf-16-be")):
        if contents.startswith(marker):
            bom, encoding = marker, codec
            break
    text = contents[len(bom):].decode(encoding)
    newline = "\r\n" if "\r\n" in text else "\n"
    assignment = re.compile(rf"^([ \t]*){re.escape(key)}[ \t]*=", re.IGNORECASE)
    result = []
    in_section = seen_section = seen_key = False

    def append_line(line):
        if result and not result[-1].endswith(("\n", "\r")):
            result.append(newline)
        result.append(line + newline)

    for line in text.splitlines(keepends=True):
        header = SECTION.fullmatch(line.rstrip("\r\n"))
        if header:
            if in_section and not seen_key:
                append_line(f"{key}={value}")
            in_section = header.group(1).casefold() == section.casefold()
            seen_section |= in_section
            seen_key = False
        elif in_section:
            match = assignment.match(line)
            if match:
                ending = line[len(line.rstrip("\r\n")):]
                if not preserve or not line.split("=", 1)[1].strip():
                    line = f"{match.group(1)}{key}={value}{ending}"
                seen_key = True
        result.append(line)

    if not seen_section:
        append_line(f"[{section}]")
        append_line(f"{key}={value}")
    elif in_section and not seen_key:
        append_line(f"{key}={value}")
    return bom + "".join(result).encode(encoding)


def replace_file(path, contents):
    mode = path.stat().st_mode & 0o777 if path.exists() else 0o660
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        staged = Path(stream.name)
        try:
            stream.write(contents)
            stream.flush()
            os.fchmod(stream.fileno(), mode)
            os.fsync(stream.fileno())
            staged.replace(path)
        finally:
            staged.unlink(missing_ok=True)


def configure(directory, public_ip, public_port, *, initialize_rcon=False):
    address = IPv4Address(public_ip)
    if address.is_unspecified or address.is_multicast or int(address) == 0xffffffff:
        raise ValueError("configure a unicast IPv4 address")
    if not 1 <= public_port <= 65535:
        raise ValueError("configure a UDP port between 1 and 65535")
    if directory.is_symlink() or directory.parent.is_symlink():
        raise ValueError("the game configuration directory must be inside the saved volume")
    directory.mkdir(mode=0o770, parents=True, exist_ok=True)
    patches = (
        ("Engine.ini", "URL", "Port", public_port),
        ("AstroServerSettings.ini", "/Script/Astro.AstroServerSettings", "PublicIP", address),
    )
    updates = []
    for filename, section, key, value in patches:
        path = directory / filename
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise ValueError(f"{filename} must be a regular game settings file")
        original = path.read_bytes() if path.exists() else b""
        updated = update_ini(original, section, key, value)
        if initialize_rcon and filename == "AstroServerSettings.ini":
            updated = update_ini(updated, section, "ConsolePort", 1234)
            updated = update_ini(updated, section, "ConsolePassword", secrets.token_hex(24), preserve=True)
        if original != updated:
            updates.append((path, updated))
    for path, updated in updates:
        replace_file(path, updated)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config-dir", type=Path, required=True)
    parser.add_argument("--public-ip", type=IPv4Address, required=True)
    parser.add_argument("--public-port", type=int, required=True)
    parser.add_argument("--initialize-rcon", action="store_true")
    args = parser.parse_args()
    os.umask(0o007)
    try:
        configure(args.config_dir, args.public_ip, args.public_port, initialize_rcon=args.initialize_rcon)
    except (OSError, ValueError):
        parser.exit(1, "Unable to apply the Playit endpoint to the game settings.\n")


if __name__ == "__main__":
    main()
