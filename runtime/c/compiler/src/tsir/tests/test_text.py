#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Length-bearing TSIR text controls and pinned embedded-NUL identities."""
from pathlib import Path
import os
import signal
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[6]
OWNER = ROOT / "runtime/c/compiler/src/tsir"
# Semantic, realization, emitter, manifest, target and skeleton hashes for names
# holding a NUL byte; equal to the retired Zig implementation's when pinned.
PINNED_IDENTITIES = [
    "ad7e741db60ebbfd43ff8db0ac11c2faf17a7fde9141a62bc6161cba6b7ca9fc",
    "1d323d67d2d6d6e2ed99e20db604503466ba9f3959b6f1ccbf8e7cd37340255c",
    "59b271ae1bbcb1d31d41929817f4b16fb439eb4f31520b5ad1d5ce98920a7138",
    "6e5cc76c7afb13fad97a74b51d4ca2f5ee7966ae1dc90b8bad5e593ce7d4b2dd",
    "1764be8671bbe93398e71367db3efead42e79f2119a7c871d0329e6c64170c2b",
    "0b2e9e0c512eabad94ba894a9841d908ff62ad831b34557d85ee0da3b3a45e2c",
]


def run(args):
    child = subprocess.Popen(args, cwd=ROOT, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, start_new_session=True)
    try:
        stdout, stderr = child.communicate(timeout=120)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
        child.communicate()
        raise
    assert child.returncode == 0, (args, stderr.decode(errors="replace"), stdout)
    return stdout


def main():
    with tempfile.TemporaryDirectory(prefix="tsir-text-") as directory:
        temp = Path(directory)
        binary = temp / "text"
        sources = [str(path) for path in sorted(OWNER.glob("*.c"))
                   if not path.name.startswith("tsir_source") and path.name != "tsir_bootstrap_manifest.c"]
        run([os.environ.get("CC", "cc"), "-std=c11", "-Wall", "-Wextra", "-Wpedantic",
             "-Werror", "-Wconversion", "-Wswitch-enum", "-Wshadow",
             "-Wstrict-prototypes", "-Wmissing-prototypes", "-fno-fast-math", "-ffp-contract=off",
             "-I" + str(OWNER), str(OWNER / "tests/test_text.c"), *sources,
             "-lm", "-o", str(binary)])
        print(run([str(binary)]).decode(), end="")
        actual = run([str(binary), "--identities"]).decode().splitlines()
    assert actual == PINNED_IDENTITIES, actual
    print("text spans: 6 pinned embedded-NUL identities passed")


if __name__ == "__main__":
    main()
