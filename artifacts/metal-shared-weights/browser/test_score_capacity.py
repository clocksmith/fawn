"""Exercise the capacity scorer's command line without loading a model."""

from __future__ import annotations

import json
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
        retained = HERE / "phi-concurrent-doe-upload-sharing-receipt.json"
        self.receipt = json.loads(retained.read_text(encoding="utf-8"))
        prompt = subprocess.check_output([sys.executable, str(SCORER), "--prompt"], text=True).rstrip("\n")
        self.receipt.update(model="Llama-3.1-8B-Instruct-q4f32_1-MLC", concurrentPrompt=prompt)
        self.arm = self.receipt["arms"][0]
        self.arm["repliesCompleted"] = True
        self.arm["memoryErrorLines"] = []
        self.concurrent = self.arm["concurrent"]
        self.concurrent.update(prompt=prompt, assistantReplies={"A": ORACLE_ANSWER, "B": ORACLE_ANSWER})

    def check_status(self, status: str) -> None:
        self.path.write_text(json.dumps(self.receipt), encoding="utf-8")
        run = subprocess.run([sys.executable, str(SCORER), str(self.path)], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0 if status == "correct" else 1, run.stderr)
        self.assertEqual(json.loads(run.stdout)["status"], status, run.stdout)

    def test_only_full_replies_are_scored(self) -> None:
        self.check_status("correct")
        for bad in (ORACLE_ANSWER + " text", ORACLE_ANSWER.replace("42", "42.0"),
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
