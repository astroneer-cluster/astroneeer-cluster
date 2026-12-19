"""Prepare the optional K3s Playit agent's Secret in an explicit context."""

import argparse
import getpass
import json
import os
import re
import stat
import subprocess
import sys
import warnings
from pathlib import Path


NAME = "playit-agent"
NAMESPACE = "astro-router"
RESOURCE = f"secret/{NAME}"
MAX_KEY_BYTES = 1024


def read_file(path):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags), "rb") as stream:
        mode = os.fstat(stream.fileno())
        if not stat.S_ISREG(mode.st_mode) or mode.st_mode & 0o077 or mode.st_uid != os.getuid():
            raise ValueError("use a private regular key file owned by the current user")
        contents = stream.read(MAX_KEY_BYTES + 1)
    if len(contents) > MAX_KEY_BYTES:
        raise ValueError("the key file is too large")
    try:
        return contents.decode("ascii")
    except UnicodeDecodeError:
        raise ValueError("the key file must contain the raw hexadecimal agent key") from None


def read_terminal():
    if not sys.stdin.isatty():
        raise ValueError("use a terminal or pass --secret-file")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            return getpass.getpass("Playit agent key: ")
        except getpass.GetPassWarning:
            raise ValueError("could not read the key with echo disabled") from None


def configure(context, read_key):
    kubectl = ["kubectl", "--context", context, "-n", NAMESPACE, "--request-timeout=10s"]

    def exists():
        result = subprocess.run(kubectl + ["get", RESOURCE, "--ignore-not-found", "-o", "name"],
                                capture_output=True, text=True, timeout=15)
        if result.returncode:
            raise ValueError("cannot check the Playit Secret in the selected context")
        return result.stdout.strip() == RESOURCE

    if exists():
        return False

    key = read_key().strip()
    if not key or len(key) > MAX_KEY_BYTES or len(key) % 2 or not re.fullmatch(r"[0-9a-fA-F]+", key):
        raise ValueError("provide the raw hexadecimal Playit agent key")
    secret = {
        "apiVersion": "v1", "kind": "Secret", "type": "Opaque",
        "metadata": {"name": NAME, "namespace": NAMESPACE},
        "stringData": {"secret-key": key},
    }
    try:
        result = subprocess.run(kubectl + ["create", "-f", "-"], input=json.dumps(secret),
                                capture_output=True, text=True, timeout=15)
        if result.returncode == 0:
            return True
    except subprocess.TimeoutExpired:
        pass

    if exists():
        return False
    raise ValueError("could not create the Playit Secret in the selected context")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--context", required=True, help="explicit Kubernetes context")
    parser.add_argument("--secret-file", type=Path, help="private local file containing the raw key")
    args = parser.parse_args()
    if not args.context.strip():
        parser.error("--context requires a nonempty name")

    try:
        read_key = read_terminal if args.secret_file is None else lambda: read_file(args.secret_file)
        created = configure(args.context, read_key)
    except ValueError as error:
        parser.exit(1, f"Playit bootstrap failed: {error}\n")
    except (OSError, subprocess.TimeoutExpired, EOFError, KeyboardInterrupt):
        parser.exit(1, "Playit bootstrap could not read the input or reach the selected cluster.\n")
    print(f"{'Created' if created else 'Preserved'} {RESOURCE} in {NAMESPACE}.")


if __name__ == "__main__":
    main()
