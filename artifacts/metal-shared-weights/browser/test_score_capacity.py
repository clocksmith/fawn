"""Exercise the capacity scorer's command line without loading a model."""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCORER = HERE / "score-capacity.py"
ORACLE_ANSWER = '{"Hazel":45,"Cedar":36,"Grove":28,"Amber":42,"Elm":54,"Delta":21,"Fern":13,"Birch":17}'


class CapacityScorerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "receipt.json"
        self.scorer = self.path.with_name(SCORER.name)
        shutil.copyfile(SCORER, self.scorer)
        # An independent test-only trust root exercises the real CLI list lookup.
        model_list = b"".join(hashlib.sha256(str(i).encode()).hexdigest().encode() + b"\n" for i in range(260))
        self.path.with_name("Llama-3.1-8B-Instruct-q4f32_1-MLC.sha256").write_bytes(model_list)
        retained = HERE / "phi-concurrent-doe-upload-sharing-receipt.json"
        self.receipt = json.loads(retained.read_text(encoding="utf-8"))
        prompt = subprocess.check_output([sys.executable, str(SCORER), "--prompt"], text=True).rstrip("\n")
        self.receipt.update(model="Llama-3.1-8B-Instruct-q4f32_1-MLC", concurrentPrompt=prompt)
        self.arm = self.receipt["arms"][0]
        self.arm["repliesCompleted"] = True
        self.arm["memoryErrorLines"] = []
        self.arm["sharedUploads"].update(listSha256=hashlib.sha256(model_list).hexdigest(),
                                         first=260, listed=260, joined=260,
                                         joinedBytes=5_018_746_880, joinedMiB=4786)

        self.concurrent = self.arm["concurrent"]
        self.concurrent.update(prompt=prompt, assistantReplies={"A": ORACLE_ANSWER, "B": ORACLE_ANSWER},
                               growthSource="current-prompt-assistant-text-utf16/v1")
        size = len(ORACLE_ANSWER)
        self.timeline = [[0, 0, 0], [500, 8, 1], [1000, 24, 18], [1500, size, size]]
        self.set_timeline(self.timeline)

    def set_timeline(self, rows: list[list[int]]) -> None:
        steps = [(c[1] > p[1], c[2] > p[2]) for p, c in zip(rows, rows[1:])]
        self.concurrent.update(timeline=rows, intervals=len(steps),
                               intervalsAGrew=sum(a for a, b in steps),
                               intervalsBGrew=sum(b for a, b in steps),
                               intervalsBothGrew=sum(a and b for a, b in steps))

    def check_status(self, status: str) -> None:
        self.path.write_text(json.dumps(self.receipt), encoding="utf-8")
        run = subprocess.run([sys.executable, str(self.scorer), str(self.path)], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0 if status in ("correct", "control-correct") else 1, run.stderr)
        self.assertEqual(json.loads(run.stdout)["status"], status, run.stdout)

    def test_only_full_replies_are_scored(self) -> None:
        self.check_status("correct")
        for bad in ("```json\n" + ORACLE_ANSWER + "\n```", ORACLE_ANSWER + " text", ORACLE_ANSWER.replace("42", "42.0"),
                    ORACLE_ANSWER.replace("42", "true"), ORACLE_ANSWER[:-1] + ',"Amber":42}',
                    ORACLE_ANSWER.replace("Birch", "Beech"), " ", "ERROR timed out"):
            with self.subTest(reply=bad):
                self.concurrent["assistantReplies"]["B"] = bad
                self.check_status("invalid")
        del self.concurrent["assistantReplies"]
        self.concurrent["replies"] = {"A": ORACLE_ANSWER, "B": ORACLE_ANSWER}
        self.check_status("invalid")

    def test_wrong_contract_and_unobserved_sharing(self) -> None:
        self.arm["sharedUploads"]["joined"] = 0
        self.check_status("invalid")
        self.arm["sharedUploads"]["joined"] = 15
        self.concurrent["prompt"] = "another task"
        self.check_status("invalid")
        self.concurrent["prompt"] = self.receipt["concurrentPrompt"]
        self.arm["outputs"]["B2"] = "ERROR device lost"
        self.check_status("invalid")

    def test_overlap_must_be_sampled_in_the_current_assistant_replies(self) -> None:
        size = len(ORACLE_ANSWER)
        for rows in (
            [[0, 0, 0], [500, size, size], [1000, size, size]],
            [[0, 0, 0], [500, size, 1], [1000, size, size]],
            [[0, 0, 0], [500, 12, 1], [500, size, size]],
            [[0, 0, 0], [500, 12, 1], [1000, 8, 2], [1500, size, size]],
            [[0, 0, 0], [500, 12, 1], [1000, size - 1, size]],
        ):
            with self.subTest(timeline=rows):
                self.set_timeline(rows)
                self.check_status("invalid")
        self.set_timeline(self.timeline)
        self.concurrent["intervalsBothGrew"] += 1
        self.check_status("invalid")
        self.set_timeline(self.timeline)
        del self.concurrent["growthSource"]
        self.check_status("invalid")
        self.concurrent["timeline"] = []
        self.check_status("invalid")

    def test_upload_floor_uses_exact_bytes(self) -> None:
        counts = self.arm["sharedUploads"]
        counts.update(joinedBytes=4_014_997_504, joinedMiB=3829)
        self.check_status("correct")
        counts["joinedBytes"] -= 1
        self.check_status("invalid")
        counts.update(joinedBytes=4_014_997_504, joinedMiB=1)
        self.check_status("invalid")

    def test_allowlist_identity_and_runtime_list_count(self) -> None:
        counts = self.arm["sharedUploads"]
        counts["listed"] = 259
        self.check_status("invalid")
        counts.update(listed=260, listSha256="0" * 64)
        self.check_status("invalid")

    def test_single_stock_control_scores_only_the_selected_site(self) -> None:
        urls = self.receipt["sites"]
        self.arm["name"] = self.receipt["armsPlanned"][0] = "stock-chrome"
        self.arm["runtime"] = "stock"
        self.arm["sharedUploads"].update(listed=0, first=0, joined=0, joinedBytes=0, joinedMiB=0)
        del self.arm["concurrent"]
        for site in ("A", "B"):
            with self.subTest(site=site):
                self.receipt.update(singleSite=site, sites={site: urls[site]})
                self.arm.update(firstSite=site, outputs={f"{site}1": "Warmup reply"},
                                singleSite={"site": site, "prompt": self.receipt["concurrentPrompt"],
                                            "assistantReply": ORACLE_ANSWER})
                self.check_status("control-correct")
                self.arm["singleSite"]["assistantReply"] = "```" + ORACLE_ANSWER + "```"
                self.check_status("invalid")
        self.receipt["singleSite"] = "A"
        self.check_status("invalid")

    def test_blockers_are_distinct_from_wrong_answers(self) -> None:
        del self.arm["concurrent"]
        self.arm["error"] = "launch timeout"
        self.arm["repliesCompleted"] = False
        self.check_status("blocked")
        self.receipt["arms"] = []
        self.receipt["complete"] = False
        self.check_status("blocked")


if __name__ == "__main__":
    unittest.main()
