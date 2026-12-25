"""runtime/c/backends/vulkan/AGENTS.md: code branches on profile bits, never on names, device IDs or drivers."""

from __future__ import annotations

import re
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "backends" / "vulkan" / "src"
IDENTITY = re.compile(r"\b(?:vendor_?id|device_?id|driver_?id|device_?name|driver_?name)\b", re.IGNORECASE)
COMMENT = re.compile(r"/\*.*?\*/|//[^\n]*", re.DOTALL)
# What each file needs the identity for. Any other file must use the profile bits.
MAY_NAME_IDENTITY = {
    "device_selection.c",  # Reads it and holds the one vendor test.
    "driver_cache.c",      # A pipeline cache belongs to one device.
    "internal.h",          # Declares the profile selector.
    "vk_abi_caps.h",       # Vulkan's own structures.
}


def names_identity(source: str) -> bool:
    return IDENTITY.search(COMMENT.sub("", source)) is not None


class VulkanVendorRule(unittest.TestCase):
    def test_the_rule_finds_an_identity(self) -> None:
        for source in ("if (vendor_id == 4318u) f();", "switch (p->vendorID) {}", "p.driverID == RADV;", "strstr(deviceName, name);"):
            self.assertTrue(names_identity(source), source)
        for source in ("/* vendorID 0x1002 */ int x;", "context->profile & DESCRIPTOR_BLOCKS", "uint32_t offset = 0x1002;"):
            self.assertFalse(names_identity(source), source)

    def test_only_the_listed_files_name_an_identity(self) -> None:
        files = [*SOURCE.rglob("*.c"), *SOURCE.rglob("*.h")]
        self.assertGreater(len(files), 10)
        found = {path.relative_to(SOURCE).as_posix() for path in files if names_identity(path.read_text(encoding="utf-8"))}
        self.assertEqual(found, MAY_NAME_IDENTITY)

    def test_there_is_one_vendor_test(self) -> None:
        selection = COMMENT.sub("", (SOURCE / "device_selection.c").read_text(encoding="utf-8"))
        self.assertEqual(re.findall(r"vendor_?ID\s*[!=]=[^)]*", selection, re.IGNORECASE), ["vendor_id != 0x1002"])


if __name__ == "__main__":
    unittest.main()
