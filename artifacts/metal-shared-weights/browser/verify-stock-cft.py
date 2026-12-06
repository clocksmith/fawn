"""Verify an extracted Chrome for Testing app against Google's pinned mac-arm64 ZIP."""

import argparse
import hashlib
import os
from pathlib import Path
import stat
import zipfile

# Official mac-arm64 chrome download for 158.0.8127.107 from the CfT version index.
VERSION = "158.0.8127.107"
ARCHIVE_SHA256 = "e4d6b2ed13ff288fc7500bb6e7398a20c173e74457f8514c0fb930811952f300"
PREFIX = "chrome-mac-arm64/Google Chrome for Testing.app/"


def digest(stream):
    h = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        h.update(block)
    return h.digest()


def verify(archive, app):
    with archive.open("rb") as source:
        if digest(source).hex() != ARCHIVE_SHA256:
            raise ValueError("Chrome for Testing archive differs from the pinned Google download")
        with zipfile.ZipFile(source) as files:
            entries = {item.filename[len(PREFIX):]: item for item in files.infolist()
                       if item.filename.startswith(PREFIX) and not item.is_dir()}
            actual = {}
            for parent, directories, names in os.walk(app, followlinks=False):
                for name in [*names, *(d for d in directories if (Path(parent) / d).is_symlink())]:
                    path = Path(parent) / name
                    actual[path.relative_to(app).as_posix()] = path
            if actual.keys() != entries.keys() or not entries:
                raise ValueError("installed app file inventory differs from the pinned archive")
            for name, item in entries.items():
                path = actual[name]
                with files.open(item) as published:
                    if stat.S_ISLNK(item.external_attr >> 16):
                        if path.is_symlink() and os.fsencode(os.readlink(path)) == published.read():
                            continue
                    elif stat.S_ISREG(path.lstat().st_mode) and path.stat().st_size == item.file_size:
                        with path.open("rb") as local:
                            if digest(local) == digest(published):
                                continue
                raise ValueError(f"installed Chrome for Testing differs at {name}")
    return len(entries)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("app", type=Path)
    args = parser.parse_args()
    print(f"{verify(args.archive, args.app)} verified entries for Chrome for Testing {VERSION}")
