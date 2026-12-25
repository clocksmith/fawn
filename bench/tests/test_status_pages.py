"""Live status pages hold no dates, hashes or pass counts (docs/status/README.md).

A commit may be linked, so link targets are not read. Two pages broke the rule
before this test; their numbers may only go down.

Run: `python3 -m unittest bench.tests.test_status_pages`.
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

STATUS = Path(__file__).resolve().parents[2] / "docs" / "status"
OLDER = {"runtime-backends-and-bench.md": 13, "cerebras-csl.md": 1}
LINK_TARGET = re.compile(r"\]\([^)]*\)")
FORBIDDEN = re.compile(
    r"\b20\d\d-\d\d-\d\d\b"
    r"|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b"
    r"|\b\d[\d,]*(?:/\d+| of \d+)? (?:tests? |cases? |checks? )?(?:passed|failed)\b")


def findings(text: str) -> list[str]:
    return FORBIDDEN.findall(LINK_TARGET.sub("]", text))


class StatusPageTests(unittest.TestCase):
    def test_pages_hold_no_dates_hashes_or_pass_counts(self) -> None:
        pages = [page for page in STATUS.glob("*.md") if page.name not in ("README.md", "CATSCAN.md")]
        self.assertGreater(len(pages), 5)
        for page in pages:
            found = findings(page.read_text(encoding="utf-8"))
            self.assertLessEqual(len(found), OLDER.get(page.name, 0), f"{page.name}: {found}")

    def test_each_kind_is_found(self) -> None:
        for text in ("Removed on 2026-12-23.", "At `cfd8a4e0b1`, it ran.", "328 passed", "12 of 14 tests failed"):
            self.assertEqual(len(findings(text)), 1, text)
        for text in ("[history](https://example.com/blob/cf89bce7b9ed/2026-09-20.md)", "Version 2 of 3 lanes", "a defaced page"):
            self.assertEqual(findings(text), [], text)


if __name__ == "__main__":
    unittest.main()
