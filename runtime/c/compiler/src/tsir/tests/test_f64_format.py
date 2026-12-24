#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Pin shared canonical/epsilon decimal formatting of 4,152 binary64 values."""
from __future__ import annotations

import hashlib
import math
import os
from pathlib import Path
import random
import signal
import struct
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[6]
TSIR = ROOT / "runtime/c/compiler/src/tsir"
# Equal to the retired Zig formatter's output for the same values when pinned.
OUTPUT_SHA256 = "f57958e5c829b9b6491c31d2d6627b4cd93dcf61e5498eacbd671607cca18d8d"


def run(args: list[str]) -> bytes:
    child = subprocess.Popen(args, cwd=ROOT, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, start_new_session=True)
    try:
        stdout, stderr = child.communicate(timeout=120)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
        child.communicate()
        raise
    if child.returncode:
        raise AssertionError((args, child.returncode, stderr.decode(errors="replace")))
    return stdout


def main() -> int:
    bits = [0, 1 << 63, 1, (1 << 63) | 1, 0x000FFFFFFFFFFFFF,
            0x0010000000000000, 0x7FEFFFFFFFFFFFFF, 0xFFEFFFFFFFFFFFFF]
    for value in [1e-7, 1e-6, 1e20, 1e21, 1e100, 1e-100, 0.1, 1.2345678901234567]:
        for adjacent in [math.nextafter(value, 0.0), value, math.nextafter(value, math.inf)]:
            for signed in [adjacent, -adjacent]:
                bits.append(int.from_bytes(struct.pack(">d", signed), "big"))
    generator = random.Random(20261026)
    while len(bits) < 4152:
        candidate = generator.getrandbits(64)
        if math.isfinite(struct.unpack(">d", candidate.to_bytes(8, "big"))[0]):
            bits.append(candidate)
    arguments = [f"{value:016x}" for value in bits]
    with tempfile.TemporaryDirectory(prefix="tsir-f64-") as directory:
        temp = Path(directory)
        c_binary = temp / "format-c"
        run([os.environ.get("CC", "cc"), "-std=c11", "-O2", "-Wall", "-Wextra",
             "-Wpedantic", "-Werror", str(TSIR / "tests/test_f64_format.c"),
             *[str(TSIR / ("tsir_" + name + ".c")) for name in
               ("format", "digest", "sha256", "schema", "emit", "kernel_body", "text")],
             "-lm", "-o", str(c_binary)])
        output = run([str(c_binary), *arguments])
    assert len(output.splitlines()) == len(bits)
    digest = hashlib.sha256(output).hexdigest()
    assert digest == OUTPUT_SHA256, digest
    print(f"TSIR f64 formatting: {len(bits)} pinned decimal cases; canonical identity and four epsilon emitters, caller errno/fenv and first-error controls passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
