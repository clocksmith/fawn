#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Check native-source admission and DXBC container framing, not GPU semantics."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import signal
import struct
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[6]
PRELUDE = "@compute @workgroup_size(1) fn main() {"
STORAGE = "@group(0) @binding(0) var<storage,read_write> data:array<u32>;"
CASES = [
    ("empty", PRELUDE + "}"),
    ("for", PRELUDE + "for(var i=0u;i<4u;i+=1u){let n=i+1u;} }"),
    ("forward-struct", "var<private> state:Later=Later(9u);" + PRELUDE +
     "let n=state.value;} struct Later{value:u32,}"),
    ("forward-type", PRELUDE + "let n=Later(9u);_ = n.value;} struct Later{value:u32,}"),
    ("composite-global", "const value=vec2i(-2,3)+vec2i(1,2);" + PRELUDE + "let n=value.x;}"),
    ("composite-literal", "const value=vec2i(1,2);" + PRELUDE + "let n=value.x;}"),
    ("override-id", "@id(7) override amount:u32=3u;" + PRELUDE + "let n=amount;}"),
    ("matrix-index", PRELUDE + "var m=mat2x2f(1,2,3,4);let n=m[1u][0u];}"),
    ("nested-members", "struct S{m:mat2x2f,v:vec2u,}" + PRELUDE +
     "var s:S;s.m[0]=vec2f(1);s.v.x=2u;let n=s.v.yx.x;}"),
    ("runtime-read", STORAGE + PRELUDE + "var i=1u;let n=data[i];}"),
    ("runtime-read-gid", STORAGE + "@compute @workgroup_size(1) fn main("
     "@builtin(global_invocation_id) gid:vec3u){let n=data[gid.x];}"),
    ("runtime-write", STORAGE + PRELUDE + "var i=1u;data[i]=2u;}"),
    ("fixed-read", "@group(0) @binding(0) var<storage,read> data:array<u32,4>;" +
     PRELUDE + "var i=1u;let n=data[i];}"),
    ("fixed-write-loop", "@group(0) @binding(0) var<storage,read_write> data:array<u32,4>;" +
     PRELUDE + "for(var i=0u;i<4u;i+=1u){data[i]=i;} }"),
    ("fixed-read-loop", PRELUDE + "var values:array<u32,4>;"
     "for(var i=0u;i<4u;i++){let n=values[i];}}"),
    ("constant-fold", PRELUDE + "let n=2u+3u;}"),
    ("switch-continuing", PRELUDE + "var n=0u;switch n{case 0u,1u:{n=2u;}default:{n=3u;}}"
     "loop{let old=n;continuing{n=old+1u;break if n>4u;}}}"),
    ("vertex", "@vertex fn main(@builtin(vertex_index) n:u32)->@builtin(position) vec4f{"
     "return vec4f(f32(n),0,0,1);}"),
    ("fragment", "@fragment fn main(@location(0) uv:vec2f)->@location(0) vec4f{"
     "return vec4f(uv,0,1);}"),
    ("unknown-name", PRELUDE + "let n=absent;}"),
    ("unknown-type", "fn helper(n:Absent){}"),
    ("duplicate-name", "fn same(){} fn same(){}"),
    ("type-mismatch", PRELUDE + "let n:u32=true;}"),
    ("duplicate-id", "@id(4) override a=1u;@id(4) override b=2u;" + PRELUDE + "}"),
    ("syntax", "fn main( {"),
    ("no-entry", "fn helper(){}"),
    ("derived-override", "override a:u32=3u;override b:u32=a+1u;" + PRELUDE + "let x=b;}"),
]

# Every other case must translate.
REJECTIONS = {
    "unknown-name": "UnknownIdentifier sema",
    "unknown-type": "UnknownType sema",
    "duplicate-name": "DuplicateSymbol sema",
    "type-mismatch": "TypeMismatch sema",
    "duplicate-id": "InvalidAttribute sema",
    "syntax": "UnexpectedToken parser",
    "no-entry": "InvalidIr dxil_emit",
}


def run(args: list[str], timeout: int = 30) -> subprocess.CompletedProcess[bytes]:
    child = subprocess.Popen(args, cwd=ROOT, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, start_new_session=True)
    try:
        stdout, stderr = child.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
        child.communicate()
        raise
    return subprocess.CompletedProcess(args, child.returncode, stdout, stderr)


def container(data: bytes) -> list[tuple[str, int]]:
    """Check independently bounded container framing, not LLVM/DXIL semantics."""
    assert len(data) >= 32 and data[:4] == b"DXBC"
    version, size, count = struct.unpack_from("<III", data, 20)
    assert version == 1 and size == len(data) and 0 < count < 16
    assert 32 + count * 4 <= len(data)
    parts = []
    for index in range(count):
        offset, = struct.unpack_from("<I", data, 32 + index * 4)
        assert 32 + count * 4 <= offset <= len(data) - 8
        tag, size = struct.unpack_from("<4sI", data, offset)
        assert size <= len(data) - offset - 8
        parts.append((tag.decode("ascii"), size))
    assert any(tag == "DXIL" for tag, _ in parts)
    return parts


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--c-driver", type=Path, default=ROOT / "runtime/c/compiler/build/test_dxil_source_cases")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="dxil-source-cases-") as directory:
        for name, source in CASES:
            path = Path(directory) / (name + ".wgsl")
            path.write_text(source, encoding="utf-8")
            result = run([str(args.c_driver.resolve()), str(path)])
            if name in REJECTIONS:
                assert result.returncode == 1 and not result.stdout, (name, result)
                assert result.stderr.decode().strip() == REJECTIONS[name], (name, result.stderr)
            else:
                assert result.returncode == 0, (name, result)
                container(result.stdout)
    print(f"DXIL source cases: {len(CASES) - len(REJECTIONS)} translated, "
          f"{len(REJECTIONS)} rejected with the expected diagnostic; no device qualification")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
