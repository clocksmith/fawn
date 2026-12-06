"""Score both full assistant replies from the browser's fixed manifest task."""

from __future__ import annotations

import argparse
import hashlib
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


# 260 tensors of at least 64 KiB in pinned Llama revision
# 3ac29bcbc3cae42adce3a2928726f51fecbdbd08, decoded to their upload dtype.
ELIGIBLE_WEIGHT_BYTES = 5_018_746_880
MIN_JOINED_BYTES = ELIGIBLE_WEIGHT_BYTES * 4 // 5
GROWTH_SOURCE = "current-prompt-assistant-text-utf16/v1"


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


def _timeline_error(concurrent: dict[str, Any], replies: dict[str, str]) -> str | None:
    timeline = concurrent.get("timeline")
    if (concurrent.get("growthSource") != GROWTH_SOURCE or not isinstance(timeline, list)
            or len(timeline) < 3):
        return "missing sampled assistant-text growth for the fixed prompt"
    for row in timeline:
        if (not isinstance(row, list) or len(row) != 3
                or any(type(value) is not int or value < 0 for value in row)):
            return "invalid assistant timeline sample"
    if timeline[0] != [0, 0, 0]:
        return "timeline must start with both replies empty"
    # JavaScript's string.length counts UTF-16 code units.
    final = [len(replies[site].encode("utf-16-le", errors="surrogatepass")) // 2 for site in SITES]
    if timeline[-1][1:] != final:
        return "final sampled lengths differ from the full assistant replies"
    grew_a = grew_b = both = 0
    observed_overlap = False
    for previous, current in zip(timeline, timeline[1:]):
        t0, a0, b0 = previous
        t1, a1, b1 = current
        if t1 <= t0 or a1 < a0 or b1 < b0:
            return "assistant timeline regressed"
        grew_a += a1 > a0
        grew_b += b1 > b0
        if a1 > a0 and b1 > b0:
            both += 1
            # A single poll can span two entire serialized replies. Require another
            # joint increase after we have already observed both partial replies.
            observed_overlap |= a0 > 0 and b0 > 0
    expected = {"intervals": len(timeline) - 1, "intervalsAGrew": grew_a,
                "intervalsBGrew": grew_b, "intervalsBothGrew": both}
    if any(type(concurrent.get(key)) is not int or concurrent[key] != value for key, value in expected.items()):
        return "growth counts disagree with the assistant timeline"
    if not observed_overlap:
        return "no joint growth observed after both partial replies were sampled"
    return None


def _score_arm(arm: dict[str, Any], single_site: str | None) -> tuple[str, str]:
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
    if single_site:
        if name != "stock-chrome" or first_site != single_site or "concurrent" in arm:
            return "invalid", "single-site control must run only its selected site on stock Chrome"
        expected_turns = {f"{single_site}1"}
    if not isinstance(outputs, dict) or not expected_turns.issubset(outputs):
        return "invalid", "missing session replies"
    if single_site and outputs.keys() != expected_turns:
        return "invalid", "single-site stock control contains other session turns"
    if any(not isinstance(v, str) or not v.strip() or v.startswith("ERROR ") for v in outputs.values()):
        return "invalid", "a session reply is empty or contains a runner error"
    if arm.get("sharedWritesRefused") != {} or arm.get("gpuErrorLines") != [] or arm.get("memoryErrorLines") != []:
        return "invalid", "GPU diagnostics are missing or contain errors"
    counts = arm.get("sharedUploads")
    if name in ("stock-chrome", "doe-sharing-off", "dawn"):
        fields = ("listed", "first", "joined", "joinedBytes", "joinedMiB")
        if not isinstance(counts, dict) or any(type(counts.get(k)) is not int or counts[k] != 0 for k in fields):
            return "invalid", "control does not show zero upload sharing"
    if name == "doe-upload-sharing":
        if not isinstance(counts, dict) or counts.get("listUnreadable") is not False:
            return "invalid", "missing or unreadable upload list"
        for field in ("listed", "first", "joined", "joinedMiB"):
            if type(counts.get(field)) is not int or counts[field] <= 0:
                return "invalid", f"expected positive upload counter {field}"
        trusted_list = Path(__file__).with_name(f"{MODEL}.sha256")
        if not trusted_list.is_file():
            return "invalid", "missing the independently verified model upload list"
        contents = trusted_list.read_bytes()
        if counts.get("listSha256") != hashlib.sha256(contents).hexdigest():
            return "invalid", "upload list identity differs from the verified model list"
        if counts["listed"] != len(contents.splitlines()):
            return "invalid", "GPU runtime listed count differs from the verified model list"
        joined = counts.get("joinedBytes")
        if type(joined) is not int or joined < MIN_JOINED_BYTES:
            return "invalid", f"requires at least {MIN_JOINED_BYTES} joined upload bytes"
        if counts["joinedMiB"] != (joined + 524_288) // 1_048_576:
            return "invalid", "rounded joined MiB disagree with the exact bytes"
    if single_site:
        control = arm.get("singleSite")
        if not isinstance(control, dict) or control.get("site") != single_site or control.get("prompt") != PROMPT:
            return "invalid", "missing single-site control or mismatched prompt"
        error = _reply_error(control.get("assistantReply"))
        return ("invalid", error) if error else ("control-correct", "single-site stock manifest matches")
    if "singleSite" in arm:
        return "invalid", "unexpected single-site control in a two-site run"
    concurrent = arm.get("concurrent")
    if not isinstance(concurrent, dict) or concurrent.get("prompt") != PROMPT:
        return "invalid", "missing or mismatched concurrent prompt"
    replies = concurrent.get("assistantReplies")
    if not isinstance(replies, dict) or replies.keys() != SITES.keys():
        return "invalid", "expected full concurrent assistant replies from A and B"
    errors = [f"{site}: {reason}" for site in SITES if (reason := _reply_error(replies[site]))]
    if errors:
        return "invalid", "; ".join(errors)
    error = _timeline_error(concurrent, replies)
    return ("invalid", error) if error else ("correct", "both manifests match with observed joint growth")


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
    single_site = receipt.get("singleSite")
    if single_site is not None and (single_site not in ("A", "B") or planned != ["stock-chrome"]):
        raise ValueError("invalid single-site stock control")
    sites = {single_site: SITES[single_site]} if single_site else SITES
    if receipt.get("model") != MODEL or receipt.get("sites") != sites or receipt.get("nothingInjected") is not True:
        return [(n, "invalid", "model, sites or unmodified-page contract differs") for n in planned]
    if receipt.get("concurrentPrompt") != PROMPT:
        return [(n, "invalid", "receipt does not identify the fixed concurrent prompt") for n in planned]
    if receipt.get("complete") is False:
        return [(n, "blocked", "incomplete receipt") for n in planned]
    if receipt.get("complete") is not True or recorded.keys() != set(planned):
        raise ValueError("receipt completion and arm inventory disagree")
    return [(name, *_score_arm(recorded[name], single_site)) for name in planned]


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
            success = success and status in ("correct", "control-correct")
    return int(not success)


if __name__ == "__main__":
    raise SystemExit(main())
