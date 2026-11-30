from __future__ import annotations

import runpy
import struct
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/brand-mac-menus.py"


def write_fixture(path: Path, values: dict[int, bytes],
                  aliases: dict[int, int]) -> None:
    """Aliases in this fixture refer to indexes in the sorted value table."""
    path.parent.mkdir()
    header = struct.pack("<IB3xHH", 5, 1, len(values), len(aliases))
    start = 12 + 6 * (len(values) + 1) + 4 * len(aliases)
    table = bytearray()
    data = bytearray()
    for rid, value in sorted(values.items()):
        table.extend(struct.pack("<HI", rid, start + len(data)))
        data.extend(value)
    table.extend(struct.pack("<HI", 0, start + len(data)))
    for rid, index in sorted(aliases.items()):
        table.extend(struct.pack("<HH", rid, index))
    path.write_bytes(header + table + data)


class TestMacMenuBranding(unittest.TestCase):
    def test_localized_aliases_remain_independent_and_repack_is_repeatable(self) -> None:
        module = runpy.run_path(str(SCRIPT))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            en = root / "en.lproj/locale.pak"
            fr = root / "fr.lproj/locale.pak"
            opaque = b"\x1f\x8bChromium"
            write_fixture(en, {
                1: b"Chromium", 2: b"About &Chromium",
                3: b"Customize and control Chromium", 4: b"Your Chromium",
                5: b"The Chromium Authors", 6: opaque,
            }, {7: 3})
            # A selected alias and an unrelated translation share one record.
            write_fixture(fr, {
                1: b"Chromium", 2: b"Sur &Chromium",
                3: b"Personnaliser Chromium", 4: b"Votre Chromium", 6: opaque,
            }, {5: 3, 7: 3})
            self.assertEqual(module["brand_locales"](root, "Fawn"), 2)
            self.assertEqual(module["read_pack"](fr), {
                1: b"Fawn", 2: b"Sur &Fawn", 3: b"Personnaliser Fawn",
                4: b"Votre Fawn", 5: b"Votre Chromium", 6: opaque,
                7: b"Votre Fawn",
            })
            self.assertEqual(module["read_pack"](en)[5], b"The Chromium Authors")
            before = [path.read_bytes() for path in (en, fr)]
            self.assertEqual(module["brand_locales"](root, "Fawn"), 0)
            self.assertEqual([path.read_bytes() for path in (en, fr)], before)
