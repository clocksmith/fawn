"""runtime/c/backends/vulkan/AGENTS.md: one vendor test, in device_selection.c, and no other."""

from __future__ import annotations

import re
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "backends" / "vulkan"
# A vendor or device ID compared with a number, or a vendor's PCI number written out.
VENDOR_TEST = re.compile(r"\b(?:vendor|device)_?ID\s*[!=]=\s*(?:0x[0-9a-f]+|\d+)\b|\b0x(?:1002|10de|8086|13b5|5143|1010|106b)\b", re.IGNORECASE)
COMMENT = re.compile(r"/\*.*?\*/|//[^\n]*", re.DOTALL)


def vendor_tests(source: str) -> list[str]:
    return VENDOR_TEST.findall(COMMENT.sub("", source))


class VulkanVendorRule(unittest.TestCase):
    def test_the_rule_finds_a_vendor_test(self) -> None:
        self.assertEqual(len(vendor_tests("if (vendor_id == 0x10de) return 1; /* 0x8086 */")), 1)
        self.assertEqual(vendor_tests("same = a->vendorID == b->vendorID;"), [])

    def test_only_device_selection_names_a_vendor(self) -> None:
        files = [*SOURCE.glob("src/**/*.[ch]"), *SOURCE.glob("include/**/*.h")]
        self.assertGreater(len(files), 10)
        found = {path.relative_to(SOURCE).as_posix(): vendor_tests(path.read_text(encoding="utf-8")) for path in files}
        self.assertEqual({name: tests for name, tests in found.items() if tests}, {"src/device_selection.c": ["vendor_id != 0x1002"]})


if __name__ == "__main__":
    unittest.main()
