from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from bench.runners.run_local_d3d12_lane import REPO_ROOT, receipt_paths


class LocalD3D12LaneTests(unittest.TestCase):
    def test_extracts_multiple_receipts(self) -> None:
        with tempfile.TemporaryDirectory(dir=REPO_ROOT / "bench" / "out") as temporary:
            root = Path(temporary)
            first = root / "first.run.json"
            second = root / "second.run.json"
            first.write_text("{}\n", encoding="utf-8")
            second.write_text("{}\n", encoding="utf-8")
            output = "\n".join(
                f"  {path.relative_to(REPO_ROOT).as_posix()}"
                for path in (first, second)
            )
            self.assertEqual(receipt_paths(output, "baseline"), [first, second])


if __name__ == "__main__":
    unittest.main()
