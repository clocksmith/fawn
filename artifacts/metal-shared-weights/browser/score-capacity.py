"""Score both full assistant replies from the browser's fixed manifest task."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

MODEL = "Llama-3.1-8B-Instruct-q4f32_1-MLC"
PROMPT = (
    "A warehouse manifest reads: Amber 42, Birch 17, Cedar 36, Delta 21, Elm 54, "
    "Fern 13, Grove 28, Hazel 45. Return one JSON object mapping each warehouse "
    "name to its listed count. Include all eight entries and no commentary."
)
EXPECTED = {"Amber": 42, "Birch": 17, "Cedar": 36, "Delta": 21,
            "Elm": 54, "Fern": 13, "Grove": 28, "Hazel": 45}
SITES = {"A": "https://chat.webllm.ai/", "B": "https://ebenezerdon.github.io/simple-webllm-chat/"}
RUNTIMES = {"stock-chrome": "stock", "dawn": "dawn", "doe-sharing-off": "doe",
            "doe-sharing-on": "doe", "doe-upload-sharing": "doe"}


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def _reply_error(reply: Any) -> str | None:
    if not isinstance(reply, str) or not reply.strip():
        return "missing full assistant reply"
    try:
        answer = json.loads(reply, object_pairs_hook=_unique_object)
    except (ValueError, RecursionError) as error:
        return f"expected one JSON object: {error}"
    if not isinstance(answer, dict) or answer.keys() != EXPECTED.keys():
        return "expected exactly the eight warehouse names"
    for name, value in EXPECTED.items():
        if type(answer[name]) is not int or answer[name] != value:
            return f"expected integer {value} for {name}"
    return None


def _score_arm(arm: dict[str, Any]) -> tuple[str, str]:
    name = arm["name"]
    if arm.get("error"):
        return "blocked", str(arm["error"])
    if arm.get("repliesCompleted") is False:
        return "blocked", "the runner reported an unfinished or failed reply"
    if arm.get("runtime") != RUNTIMES[name] or arm.get("runtimeAbiMismatchLogged") is not False:
        return "invalid", "runtime identity or ABI check failed"
    if arm.get("repliesCompleted") is not True:
        return "invalid", "missing completion evidence"
    outputs = arm.get("outputs")
    first_site = arm.get("firstSite")
    if first_site not in ("A", "B"):
        return "invalid", "missing first site"
    survivor = "B" if first_site == "A" else "A"
    expected_turns = {f"{site}{i}" for site in SITES for i in range(1, 5)}
    expected_turns.add(f"{survivor}afterFirstClosed")
    if not isinstance(outputs, dict) or not expected_turns.issubset(outputs):
        return "invalid", "missing session replies"
    if any(not isinstance(v, str) or not v.strip() or v.startswith("ERROR ") for v in outputs.values()):
        return "invalid", "a session reply is empty or contains a runner error"
    if arm.get("sharedWritesRefused") != {} or arm.get("gpuErrorLines") != [] or arm.get("memoryErrorLines") != []:
        return "invalid", "GPU diagnostics are missing or contain errors"
    concurrent = arm.get("concurrent")
    if not isinstance(concurrent, dict) or concurrent.get("prompt") != PROMPT:
        return "invalid", "missing or mismatched concurrent prompt"
    counts = arm.get("sharedUploads")
    if name in ("stock-chrome", "doe-sharing-off", "dawn"):
        if not isinstance(counts, dict) or any(counts.get(k) != 0 for k in ("listed", "first", "joined", "joinedMiB")):
            return "invalid", "control does not show zero upload sharing"
    if name == "doe-upload-sharing":
        if not isinstance(counts, dict) or counts.get("listUnreadable") is not False:
            return "invalid", "missing or unreadable upload list"
        for field in ("listed", "first", "joined", "joinedMiB"):
            if type(counts.get(field)) is not int or counts[field] <= 0:
                return "invalid", f"expected positive upload counter {field}"
    replies = concurrent.get("assistantReplies")
    if not isinstance(replies, dict) or replies.keys() != SITES.keys():
        return "invalid", "expected full concurrent assistant replies from A and B"
    errors = [f"{site}: {reason}" for site in SITES if (reason := _reply_error(replies[site]))]
    return ("invalid", "; ".join(errors)) if errors else ("correct", "both manifests match")


def _score_file(path: Path) -> list[tuple[str | None, str, str]]:
    receipt = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_unique_object)
    if not isinstance(receipt, dict) or receipt.get("schema") != "fawn.shared-weights-real-model/v1":
        raise ValueError("expected a real-model receipt")
    planned = receipt.get("armsPlanned")
    if not isinstance(planned, list) or not planned or not all(isinstance(n, str) and n in RUNTIMES for n in planned):
        raise ValueError("invalid planned arms")
    arms = receipt.get("arms")
    if not isinstance(arms, list) or not all(isinstance(a, dict) and a.get("name") in planned for a in arms):
        raise ValueError("invalid recorded arms")
    recorded = {a["name"]: a for a in arms}
    if len(recorded) != len(arms) or len(set(planned)) != len(planned):
        raise ValueError("duplicate arms")
    if receipt.get("model") != MODEL or receipt.get("sites") != SITES or receipt.get("nothingInjected") is not True:
        return [(n, "invalid", "model, sites or unmodified-page contract differs") for n in planned]
    if receipt.get("concurrentPrompt") != PROMPT:
        return [(n, "invalid", "receipt does not identify the fixed concurrent prompt") for n in planned]
    if receipt.get("complete") is False:
        return [(n, "blocked", "incomplete receipt") for n in planned]
    if receipt.get("complete") is not True or recorded.keys() != set(planned):
        raise ValueError("receipt completion and arm inventory disagree")
    return [(name, *_score_arm(recorded[name])) for name in planned]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prompt", action="store_true", help="print the exact concurrent prompt and exit")
    parser.add_argument("receipts", metavar="RECEIPT", type=Path, nargs="*")
    args = parser.parse_args()
    if args.prompt and not args.receipts:
        print(PROMPT)
        return 0
    if args.prompt or not args.receipts:
        parser.error("supply either --prompt or one or more receipt files")
    success = True
    for path in args.receipts:
        try:
            rows = _score_file(path)
        except (OSError, ValueError, RecursionError) as error:
            rows = [(None, "invalid", str(error))]
        for name, status, reason in rows:
            print(json.dumps({"receipt": str(path), "arm": name, "status": status, "reason": reason}))
            success = success and status == "correct"
    return int(not success)


if __name__ == "__main__":
    raise SystemExit(main())
