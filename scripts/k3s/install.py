"""Stage the Astroneer K3s deployment in a configurable installation home."""

import argparse
import errno
import os
import shutil
import sys
import tempfile
from pathlib import Path


SOURCE = Path(__file__).resolve().parents[2]
BUNDLE_DIRECTORIES = (Path("deploy/k3s"), Path("docs"), Path("scripts/k3s"))
REQUIRED_FILES = (
    Path("deploy/k3s/overlays/single-node/kustomization.yaml"),
    Path("docs/SPEC.md"),
    Path("scripts/k3s/install.py"),
)


def choose_home(override):
    if override is not None:
        return Path(override).expanduser().resolve()
    configured = os.environ.get("ASTRONEER_HOME")
    if configured and configured.strip():
        return Path(configured).expanduser().resolve()

    default = Path.home() / ".astroneer"
    if sys.stdin.isatty():
        try:
            answer = input(f"Installation home [{default}]: ")
        except EOFError:
            answer = ""
        if answer.strip():
            return Path(answer).expanduser().resolve()
    return default.resolve()


def existing_bundle(path):
    if not path.exists() and not path.is_symlink():
        return False
    if path.is_symlink() or not all((path / file).is_file() for file in REQUIRED_FILES):
        raise ValueError(f"{path} already exists and is not an Astroneer installation")
    return True


def install(install_home):
    for relative in BUNDLE_DIRECTORIES:
        if install_home.is_relative_to((SOURCE / relative).resolve()):
            raise ValueError("installation home must be outside the files being copied")

    install_home.mkdir(mode=0o700, parents=True, exist_ok=True)
    destination = install_home / "cluster"
    if existing_bundle(destination):
        return destination, False

    with tempfile.TemporaryDirectory(prefix=".install-", dir=install_home) as temporary:
        bundle = Path(temporary) / "cluster"
        bundle.mkdir(mode=0o700)
        for relative in BUNDLE_DIRECTORIES:
            shutil.copytree(SOURCE / relative, bundle / relative, symlinks=True)
        try:
            bundle.rename(destination)
        except OSError as error:
            if error.errno in (errno.EEXIST, errno.ENOTEMPTY) and existing_bundle(destination):
                return destination, False
            raise
    return destination, True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", metavar="PATH", help="installation home (default: ~/.astroneer)")
    args = parser.parse_args()
    if args.home is not None and not args.home.strip():
        parser.error("--home requires a nonempty path")
    os.umask(0o077)
    try:
        destination, created = install(choose_home(args.home))
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"Astroneer installation failed: {error}\n")

    print(f"Installation home: {destination.parent}")
    print(f"{'Staged deployment files' if created else 'Preserved existing deployment files'}: {destination}")


if __name__ == "__main__":
    main()
