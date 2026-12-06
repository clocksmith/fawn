"""Print Doe whole-upload SHA-256s from the pinned public WebLLM 8B model.

Usage and source URLs are in Llama-3.1-8B-Instruct-q4f32_1-MLC.provenance.json.
Supply the downloaded snapshot directory and Hugging Face's revision metadata
with blobs=true. The output is emitted only after every LFS object is verified.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path


MODEL = "mlc-ai/Llama-3.1-8B-Instruct-q4f32_1-MLC"
REVISION = "3ac29bcbc3cae42adce3a2928726f51fecbdbd08"
MANIFEST_SHA256 = "56394dbfa87e9c16c6e653acd84200bdbfff6604f7bf1445d8b37ec4e2b70e85"
LFS_INDEX_SHA256 = "dfb1e2bea6f22fc9f3f5b81e4b79c21a9810f7b8e2ddc8baf3db7ccca638cf2e"
MIN_BYTES = 65_536


def shard_index(metadata_path: Path) -> dict[str, tuple[int, str]]:
    metadata = json.loads(metadata_path.read_bytes())
    if metadata["id"] != MODEL or metadata["sha"] != REVISION:
        raise ValueError("model or revision mismatch")
    index = {f["rfilename"]: (f["lfs"]["size"], f["lfs"]["sha256"])
             for f in metadata["siblings"] if f["rfilename"].startswith("params_shard_")}
    canonical = "".join(f"{name} {size} {digest}\n" for name, (size, digest) in sorted(index.items()))
    if hashlib.sha256(canonical.encode()).hexdigest() != LFS_INDEX_SHA256:
        raise ValueError("pinned LFS filenames, sizes or object IDs changed")
    return index


def upload_digest(raw: memoryview, dtype: str, elements: int) -> str:
    if dtype == "uint32" and len(raw) == 4 * elements:
        return hashlib.sha256(raw).hexdigest()
    if dtype != "float32" or len(raw) != 2 * elements:
        raise ValueError("unsupported tensor storage")
    # TVM decodes a stored BF16 word into the high 16 bits of a little-endian F32.
    decoded = bytearray(4 * elements)
    decoded[2::4] = raw[0::2]
    decoded[3::4] = raw[1::2]
    return hashlib.sha256(decoded).hexdigest()


def generate(snapshot: Path, metadata_path: Path) -> list[str]:
    manifest = (snapshot / "ndarray-cache.json").read_bytes()
    if hashlib.sha256(manifest).hexdigest() != MANIFEST_SHA256:
        raise ValueError("tensor manifest digest mismatch")
    index = shard_index(metadata_path)
    hashes = set()
    for shard in json.loads(manifest)["records"]:
        name = shard["dataPath"]
        size, oid = index.pop(name)
        data = memoryview((snapshot / name).read_bytes())
        if len(data) != size or hashlib.sha256(data).hexdigest() != oid:
            raise ValueError(f"{name}: LFS digest or length mismatch")
        for record in shard["records"]:
            start = record["byteOffset"]
            end = start + record["nbytes"]
            if start < 0 or end > size or record["format"] != "f32-to-bf16":
                raise ValueError(f"{name}: invalid tensor range or storage format")
            elements = math.prod(record["shape"])
            if 4 * elements >= MIN_BYTES:
                hashes.add(upload_digest(data[start:end], record["dtype"], elements))
    if index:
        raise ValueError("pinned shards missing from manifest")
    return sorted(hashes)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("hf_revision_metadata", type=Path)
    args = parser.parse_args()
    print("\n".join(generate(args.snapshot, args.hf_revision_metadata)))
