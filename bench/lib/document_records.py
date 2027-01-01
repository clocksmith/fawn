"""Use the checked document codec for current guides and historical evidence."""
from __future__ import annotations

from pathlib import Path
import subprocess


_CODEC = Path(__file__).resolve().parents[2] / "scripts/documents.mjs"


def document_path(path: Path) -> Path:
    if path.suffix != ".md" or path.exists():
        return path
    special = {"CATSCAN.md": "catscan.json", "INTENT.md": "intent.json",
               "component-index.md": "component-index.json"}
    target = path.with_name(special.get(path.name, path.stem + ".doc.jsonl"))
    return target if target.exists() else path


def read_document(path: Path) -> str:
    source = document_path(path)
    if source.name.endswith(".doc.jsonl"):
        try:
            return subprocess.check_output(
                ["node", str(_CODEC), "decode", str(source)], stderr=subprocess.PIPE,
            ).decode("utf-8")
        except subprocess.CalledProcessError as err:
            raise ValueError(f"Invalid document: {source}") from err
    return source.read_text(encoding="utf-8")


def encode_document(text: str) -> str:
    return subprocess.check_output(
        ["node", "--input-type=module", "-e",
         "import {encode} from '" + _CODEC.as_uri() + "';"
         "import {readFileSync} from 'node:fs';process.stdout.write(encode(readFileSync(0)));"],
        input=text.encode("utf-8"),
    ).decode("utf-8")
