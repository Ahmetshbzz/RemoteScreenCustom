"""Publish staged files on one volume, restoring the old set on a failed rename."""
import os
from pathlib import Path
import sys

FILES = ("bin/remote-screen", "capture", "receiver", "speaker", "display-mode", "watchdog.sh")


def publish(stage, support, app):
    backup = stage / "previous"
    backup.mkdir()
    (backup / "bin").mkdir()
    files = [(stage / name, support / name, backup / name) for name in FILES]
    incoming = stage / "Remote Screen.app"
    old_app = backup / "Remote Screen.app"
    if not incoming.is_dir() or incoming.is_symlink():
        raise ValueError("Missing staged launcher")
    if app.is_symlink() or (app.exists() and not app.is_dir()):
        raise ValueError("Unexpected launcher destination")
    # Hard links keep the exact old signed inode without copying running files.
    # All backups must succeed before changing any installed file.
    for src, dest, saved in files:
        if not src.is_file() or src.is_symlink() or dest.is_symlink():
            raise ValueError(f"Unexpected deployment path: {dest.name}")
        if dest.exists():
            if not dest.is_file():
                raise ValueError(f"Not a file: {dest.name}")
            os.link(dest, saved)

    changed = []
    try:
        for src, dest, saved in files:
            os.replace(src, dest)
            changed.append((dest, saved))
        if app.exists():
            os.replace(app, old_app)
        os.replace(incoming, app)
    except BaseException:
        failures = []
        if old_app.exists():
            changed.append((app, old_app))
        for dest, saved in reversed(changed):
            try:
                if saved.exists():
                    os.replace(saved, dest)
                else:
                    dest.unlink(missing_ok=True)
            except OSError:
                failures.append(dest.name)
        if failures:
            raise RuntimeError(f"Restore {failures} from {backup}")
        raise


if __name__ == "__main__":
    publish(*map(Path, sys.argv[1:]))
