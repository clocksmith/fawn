#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Pin canonical semantic SHA-256 and typed rejection counts for WGSL sources.

The digests were equal to the retired Zig implementation's when pinned. A
deliberate change to canonical semantics must update them.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[6]
PRELUDE = "@compute @workgroup_size(1) fn main() {"
STORAGE = "@group(0) @binding(0) var<storage,read_write> output: array<u32>;"
CASES = [
    ("empty", PRELUDE + "}", 0),
    ("while", PRELUDE + "var i = 0u; while i < 3u { i += 1u; } }", 1),
    ("loop-break", PRELUDE + "loop { break; } }", 1),
    ("continuing-local", STORAGE + PRELUDE + "var i = 0u; loop { let limit = 3u; i += 1u; continuing { output[0u] = i; break if i >= limit; } } }", 1),
    ("continuing-for", STORAGE + PRELUDE + "var i = 0u; loop { i += 1u; continuing { for (var j = 0u; j < 2u; j += 1u) { output[j] = i; } break if i >= 3u; } } }", 1),
    ("switch-nested", STORAGE + PRELUDE + "let choice = 1u; switch choice { case 0u, 1u: { let value = 2u; output[0u] = value; } default: { let value = 3u; switch value { case 3u: { output[0u] = value; } default: {} } } } }", 0),
    ("switch-loop-projection", STORAGE + PRELUDE + "switch 1u { case 1u: { var i = 0u; while i < 2u { output[i] = i; i += 1u; } } default: {} } }", 0),
    ("mixed-nesting", STORAGE + PRELUDE + "var count = 0u; if count == 0u { loop { count += 1u; if count > 2u { break; } continuing { output[0u] = count; } } } }", 1),
    ("decreasing-for", PRELUDE + "for (var i = 4u; i > 0u; i -= 1u) {} }", 1),
    ("local-const-bound", PRELUDE + "const limit = 4u; for (var i = 0u; i < limit; i += 1u) {} }", 0),
    ("local-let-bound", PRELUDE + "let limit = 4u; for (var i = 0u; i < limit; i += 1u) {} }", 0),
    ("phony-assignment", STORAGE + PRELUDE + "_ = output[0u]; }", 0),
    ("nested-vector-swizzle-values", STORAGE + PRELUDE +
     "var v = vec4u(1u,2u,3u,4u); output[0u] = v.zy.x; let q = v.yx; output[1u] = q.y; }", 0),
    ("nested-aggregate-access", "struct S{v:vec4f,m:mat2x2f,a:array<vec4f,2>}" + PRELUDE +
     "var s:S;let pair=s.v.xy;let element=s.v.z;let column=s.m[1u];"
     "let lane=s.m[1u][0u];let item=s.a[1u].yx;}", 0),
    ("contextual-vector-declaration", PRELUDE + "let pair:vec2i=vec2(1,2);}", 0),
    ("contextual-vector-argument", "fn take(x:vec2i){}" + PRELUDE + "take(vec2(1,2));}", 0),
    ("contextual-vector-return", "fn give()->vec2i{return vec2(1,2);}" + PRELUDE + "let x=give();}", 0),
    ("default-vector-bitcast", PRELUDE + "let x=bitcast<vec2u>(vec2(1,2));}", 0),
    ("default-float-vector-bitcast", PRELUDE + "let x=bitcast<vec2u>(vec2(1.0,2.0));}", 0),
    ("opaque-sampler", "@group(0) @binding(0) var s: sampler;" + PRELUDE + "_ = s; }", 1),
    ("opaque-comparison-sampler", "@group(0) @binding(0) var s: sampler_comparison;" + PRELUDE + "_ = s; }", 1),
    ("opaque-texture-2d", "@group(0) @binding(0) var t: texture_2d<f32>;" + PRELUDE + "_ = textureDimensions(t); }", 1),
    ("opaque-depth-2d", "@group(0) @binding(0) var t: texture_depth_2d;" + PRELUDE + "_ = textureDimensions(t); }", 1),
    ("opaque-storage-2d", "@group(0) @binding(0) var t: texture_storage_2d<rgba8unorm, write>;" + PRELUDE + "_ = textureDimensions(t); }", 1),
    ("packed-indirect-unpack", "requires packed_4x8_integer_dot_product;" + STORAGE +
     "@group(0) @binding(1) var<storage,read> indices: array<u32>;"
     "@group(0) @binding(2) var<storage,read> table: array<u32>;" + PRELUDE +
     "for (var i = 0u; i < 4u; i += 1u) { output[i] = table[unpack4xU8(indices[i]).x]; } }", 0),
    ("packed-all-runtime", "requires packed_4x8_integer_dot_product;" + STORAGE + PRELUDE +
     "var u = vec4u(1u,2u,3u,4u); var v = vec4i(-1,2,-3,4); var p = output[0u];"
     "output[0u] = pack4xU8(u); output[1u] = pack4xI8(v);"
     "output[2u] = pack4xU8Clamp(u); output[3u] = pack4xI8Clamp(v);"
     "output[4u] = unpack4xU8(p).x; output[5u] = bitcast<u32>(unpack4xI8(p).y);"
     "output[6u] = dot4U8Packed(p,p); output[7u] = bitcast<u32>(dot4I8Packed(p,p)); }", 0),
    ("packed-abstract-arguments", "requires packed_4x8_integer_dot_product;" + STORAGE + PRELUDE +
     "output[0u] = unpack4xU8(7 + 1).x;"
     "output[1u] = dot4U8Packed(1 + 2, 4); output[2u] = pack4xU8(vec4(1,2,3,4)); }", 0),
    ("ldexp-abstract", STORAGE + PRELUDE +
     "output[0u] = u32(ldexp(1 + 1, 3)); output[1u] = u32(ldexp(vec2(1.0,2.0),vec2(3,4)).y); }", 0),
    ("ldexp-inferred-integer-vector-admission", STORAGE + PRELUDE +
     "output[0u] = u32(ldexp(vec2(1,2),vec2(3,4)).y); }", 0),
    ("packed-local-const-admission", "requires packed_4x8_integer_dot_product;" + STORAGE + PRELUDE +
     "const word = 7; output[0u] = unpack4xU8(word + 1).x; }", 0),
]
DIGESTS = {
    "empty": "fd301b14c9c029d369cbc035ca09f69f2ecc7842a4cbefcf03fc3f646b173adc",
    "while": "a0d458c1bfb3695e98cc46838ba6cb7ed59dea45c1e7d3e5a673e5c87a4d4da2",
    "loop-break": "1db3cec4fb0435d50a7cb8e71ecb82d835b346bef857fb49f387246c3bd2260f",
    "continuing-local": "6fc0c269d1a9556b3a1452eb3babc1141cf457c366bc92855b0b3e19760c8033",
    "continuing-for": "2caa34439467a0401eaa1b649a80ad53c5f4d54ac5e2e1fa37ad0a86cfe50c8a",
    "switch-nested": "73d6aac6382cffb2259de2ca64811606e347bc94cdd4e66fdcb7aa2747d6becd",
    "switch-loop-projection": "88093d614c13a55854b8db2918b74c29cb5c3135fd7d06b68b97ae9c436edad5",
    "mixed-nesting": "c52828d4f17eb203fd68fab571dfd6a6c199a9285d6b18bfb22f27bb29db17d5",
    "decreasing-for": "f516b2dfcc1431f1c13b7d7ae6c5dc21cd816216ab4617fd73bcc0634effce78",
    "local-const-bound": "ca1bac592daa9bd2251d95a04d23b65dbe8a9a10a1be020c31f5b77057a8ef0a",
    "local-let-bound": "34356a4a0fd2c6ebfc0ad6aca3664850bc9d5945fa038a7deca836ef01fb1a40",
    "phony-assignment": "0f85fd4b22698ea6459b29fba86ecaa051428fbcba36eff83a6ba8e6919b7a68",
    "nested-vector-swizzle-values": "adb33af2406febf835195935551caad7bf171e005c6aff5c8309e0472d3d3ecb",
    "nested-aggregate-access": "130e088255e1772322b603326d5455b634106bd54642d9ca583c6b7e30cfa99d",
    "contextual-vector-declaration": "8318ac1696f46cac600fe5111361795756e36335bf77a93fc2e0d575fba4e00d",
    "contextual-vector-argument": "04ce638c8db6542476bdb1bdb5f19d7694afcf0ff968cc268526a87b8a9420a2",
    "contextual-vector-return": "113d13ae69f70e2ad65c4f4545645537d935ad74fe181725fc3628aaaa63e002",
    "default-vector-bitcast": "93ea6b45e79ea23265cd6a05b2389cf788d71b6c78ba59a7ee053a48ade39692",
    "default-float-vector-bitcast": "30fbec779e75b28055dcce602e4e5a48413a45499282aacac78a546936139cd2",
    "opaque-sampler": "5d63abceba60afdb98a2e3c22071b44d748252bcd88abf8624743a447b1f8b68",
    "opaque-comparison-sampler": "539e571617f77e67e930997245d16abbc46bc19890e7aefbfb199c21d0167bc6",
    "opaque-texture-2d": "cef917a8009ea95ab026fd8b4e888bc05c5cf8de4c754ffa2c58b7df85327f12",
    "opaque-depth-2d": "cfa9d581fd0d1ab5d2f34d846faa026fcc48773673392ff03f0408c10bf88a5c",
    "opaque-storage-2d": "aa96099cc8f2ab82e381d365b1e1e056f12aae255e10ac35200596aadd807892",
    "packed-indirect-unpack": "7f08f23ca1f2bbafe0d3bc1ba608845728a60a498103bbf48ce47463f1cbf7f3",
    "packed-all-runtime": "151c3c6c1acda7e19c4febda11e513925f217bbe08fb138c0c5f78afa759e699",
    "packed-abstract-arguments": "4866a5f0473a9148213643afffc3c7c89fd37149a301d4b4da58ef866e9a0770",
    "ldexp-abstract": "e26be1cd351c0953019dd81d36cb6ec9a1dd8c99fffbab92b397d5d281529404",
    "ldexp-inferred-integer-vector-admission": "1eb2c3fbe9bbd18b2095ea7349290907f5dc673bbd18f0360f31f511bc3bbc69",
    "packed-local-const-admission": "724cecc522124011b5c8dc7ee84522ce5ace5a7aa4a41870e1d313e28c528ea6",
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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--c-driver", type=Path, default=ROOT / "runtime/c/compiler/build/test_source_digests")
    args = parser.parse_args()
    assert set(DIGESTS) == {name for name, _, _ in CASES}
    with tempfile.TemporaryDirectory(prefix="tsir-source-digests-") as directory:
        for name, source, rejection_count in CASES:
            path = Path(directory) / (name + ".wgsl")
            path.write_text(source)
            result = run([str(args.c_driver.resolve()), str(path)])
            assert result.returncode == 0, (name, result)
            digest = hashlib.sha256(result.stdout).hexdigest()
            assert digest == DIGESTS[name], (name, digest, result.stdout.decode())
            semantic = json.loads(result.stdout)
            assert len(semantic["rejections"]) == rejection_count, (name, semantic["rejections"])
    print(f"TSIR source semantics: {len(CASES)} pinned canonical SHA-256 cases passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
