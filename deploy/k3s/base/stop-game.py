"""Ask the pinned launcher to save and exit within the Pod termination grace period."""

import os
import signal
from contextlib import ExitStack
from pathlib import Path


LAUNCHER = b"python3\0AstroTuxLauncher.py\0start\0"


def stop(parent=1):
    children = Path(f"/proc/{parent}/task/{parent}/children").read_text().split()
    with ExitStack() as files:
        launcher = None
        for child in children:
            try:
                # Pin the process before matching so a recycled PID cannot receive SIGINT.
                fd = os.pidfd_open(int(child))
                files.callback(os.close, fd)
                process = Path("/proc") / child
                if (process / "cmdline").read_bytes() != LAUNCHER:
                    continue
                if f"PPid:\t{parent}" not in (process / "status").read_text().splitlines():
                    continue
            except (FileNotFoundError, ProcessLookupError):
                continue
            if launcher is not None:
                raise RuntimeError("multiple launcher children")
            launcher = fd

        if launcher is None:
            return
        try:
            # Finish the hook before PID 1 exits and the kernel tears down its PID namespace.
            signal.pidfd_send_signal(launcher, signal.SIGINT)
        except ProcessLookupError:
            return


if __name__ == "__main__":
    stop()
