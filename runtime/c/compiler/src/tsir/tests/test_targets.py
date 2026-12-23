#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Pinned target/emitter identities and bounded I/O failures.

The pinned digests are the last ones the retired Zig implementation produced;
published manifests carry the same values.
"""
import hashlib
import os
from pathlib import Path
import signal
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[6]
TSIR = ROOT / "runtime/c/compiler/src/tsir"
EMITTER_DIR = "runtime/c/compiler/src/tsir/reference_emitters"
# Descriptor hashes for webgpu-generic, msl and spir-v, then emitter digests for
# webgpu, msl, spir-v and dxil.
PINNED_IDENTITIES = [
    "1bb3a7dc6a798e8cc9eae1e660800b9163469cbda67e14c75fe6a10ef342ade9",
    "4c9fff2b7ad274f8364cc2d57e68583011948992b865731d15b917c9c08cff2b",
    "401c8879b3e684854fe5052127aba26f626846fe005df5e144a3d88e4be14ec3",
    "a4cdc3b914ec02b859b0f1178613d0568051075abe0313db66df48747bf0654c",
    "3bbb36b80e653499efa6ee730abf5edf8dd495e21f86c467e518534f5aab222b",
    "02a59837d4f9810f334c94eaabb7bb7e56ec7377dcc275028b899045aad640c9",
    "746ac8ad47f580d6c43ae63ba012686c6b886ff80e9e5496511abeafc3cce316",
]


def run(args, cwd=ROOT):
    proc = subprocess.Popen(args, cwd=cwd, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        stdout, stderr = proc.communicate(timeout=60)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        stdout, stderr = proc.communicate()
        raise AssertionError(f"timed out: {args!r}\n{stderr}")
    if proc.returncode:
        raise AssertionError(f"exit {proc.returncode}: {args!r}\n{stderr}\n{stdout}")
    return stdout


def main():
    with tempfile.TemporaryDirectory(prefix="tsir-targets-") as directory:
        temp = Path(directory)
        binary = temp / "targets"
        run([os.environ.get("CC", "cc"), "-std=c11", "-Wall", "-Wextra",
             "-Wpedantic", "-Werror", "-Wconversion", "-Wswitch-enum",
             "-I" + str(TSIR), "-I" + str(TSIR / "tests"),
             str(TSIR / "tests/test_targets.c"), str(TSIR / "tsir_targets.c"),
             str(TSIR / "tsir_sha256.c"), str(TSIR / "tsir_text.c"), str(TSIR / "tsir_file.c"), "-o", str(binary)])
        print(run([str(binary)]), end="")
        c_digests = run([str(binary), "--digests", str(ROOT)]).splitlines()
        assert c_digests == PINNED_IDENTITIES, c_digests
        missing = temp / "missing"
        untouched = "a5" * 32
        assert run([str(binary), "--emitter", "0", str(missing)]).strip() == "2 " + untouched
        assert run([str(binary), "--emitter", "99", str(ROOT)]).strip() == "2 " + untouched
        assert run([str(binary), "--backend", "1", str(ROOT)]).strip() == "3 " + untouched
        assert run([str(binary), "--backend", "99", str(ROOT)]).strip() == "2 " + untouched
        assert run([str(binary), "--invalid-utf8"]).strip() == "2 " + untouched
        source_root = temp / "sources-λ"
        source_dir = source_root / EMITTER_DIR
        source_dir.mkdir(parents=True)
        content = {"emit_webgpu.zig": b"emitter", "emit_kernel_body.zig": b"body",
                   "emit_semantic_metadata.zig": b"metadata"}
        for name, data in content.items():
            (source_dir / name).write_bytes(data)
        expected = hashlib.sha256(b"emitterbodymetadata").hexdigest()
        assert run([str(binary), "--emitter", "0", str(source_root)]).strip() == "0 " + expected
        (source_dir / "emit_dxil.zig").write_bytes(b"dxil")
        (source_dir / "emit_text_skeleton.zig").write_bytes(b"common")
        dxil_expected = hashlib.sha256(b"dxilcommonbodymetadata").hexdigest()
        assert run([str(binary), "--backend", "3", str(source_root)]).strip() == "0 " + dxil_expected
        (source_dir / "emit_text_skeleton.zig").unlink()
        assert run([str(binary), "--backend", "3", str(source_root)]).strip() == "2 " + untouched
        first = source_dir / "emit_webgpu.zig"
        first.write_bytes(b"x" * (1024 * 1024 + 1))
        assert run([str(binary), "--emitter", "0", str(source_root)]).strip() == "4 " + untouched
        first.unlink()
        first.mkdir()
        assert run([str(binary), "--emitter", "0", str(source_root)]).strip() == "2 " + untouched
        first.rmdir()
        os.mkfifo(first)
        assert run([str(binary), "--emitter", "0", str(source_root)]).strip() == "2 " + untouched
        print("targets: 7 pinned identities, 11 source/error checks (including non-ASCII path and invalid UTF-8) passed")


if __name__ == "__main__":
    main()
