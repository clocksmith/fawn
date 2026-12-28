"""Build a timing-only development mask. Text never goes to a predictor."""
import json
import math
import os
from pathlib import Path
import re
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(os.getenv("AMI", Path.home() / ".local/share/deco/speech/ami"))
RATE = 16000


def sentences(words):
    tokens = []
    for word in words:
        if word.tag.split("}")[-1] != "w":
            continue
        text = word.text or ""
        if word.get("punc") == "true":
            if tokens and re.search(r"[.!?]", text):
                yield tokens
                tokens = []
        elif word.get("starttime") and word.get("endtime"):
            token = re.sub("[^a-z0-9]", "", text.casefold())
            if token:
                tokens.append((token, float(word.get("starttime")), float(word.get("endtime"))))
    if tokens:
        yield tokens


def build():
    split = json.loads((ROOT / "split.json").read_text())
    segments = json.loads((ROOT / "segments.json").read_text())
    seen = set()
    ranges = {}
    counts = dict(train=0, dev=0, repeated=0, kept=0)
    with zipfile.ZipFile(ROOT / "notes/manual.zip") as archive:
        meetings = ET.fromstring(archive.read("corpusResources/meetings.xml"))
        for part in ("train", "dev"):
            covered = set()
            for meeting in meetings.iter("meeting"):
                name = meeting.get("observation")
                if name not in split[part]:
                    continue
                for speaker in meeting.iter("speaker"):
                    key = f"{name}.Headset-{speaker.get('channel')}"
                    if key in covered:
                        raise ValueError(f"Duplicate track for {key}")
                    covered.add(key)
                    if part == "dev":
                        ranges[key] = []
                    if speaker.get("global_name") != segments[key]["speaker"]:
                        raise ValueError(f"Speaker mismatch for {key}")
                    source = f"words/{name}.{speaker.get('nxt_agent')}.words.xml"
                    for words in sentences(ET.fromstring(archive.read(source))):
                        counts[part] += 1
                        sentence = tuple(w[0] for w in words)
                        if part == "train":
                            seen.add(sentence)
                            continue
                        if sentence in seen:
                            counts["repeated"] += 1
                            continue
                        seen.add(sentence)
                        start = math.ceil(words[0][1] * RATE)
                        end = math.floor(words[-1][2] * RATE)
                        if end > start:
                            ranges[key].append([start, end])
                            counts["kept"] += 1
            expected = {f"{name}.Headset-{i}" for name in split[part] for i in range(4)}
            if covered != expected:
                raise ValueError(f"Incomplete transcript coverage for {part}")
    return dict(counts=counts, ranges=ranges)


if __name__ == "__main__":
    print(json.dumps(build()))
