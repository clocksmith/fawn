#!/usr/bin/env python3
"""Apply the bundle name to native menu strings in Chromium's GRIT v5 packs."""

from __future__ import annotations

import argparse
import re
import struct
import tempfile
from pathlib import Path


# Resolve resource IDs from the packaged English menu text. IDs and alias
# assignments can change on every Chromium roll and between translations.
MENU_LABELS = (
    "Chromium",
    "About &Chromium",
    "About Chromium",
    "$1 - Chromium",
    "Get help with Chromium",
    "Customize and control Chromium",
    "Customize and control Chromium. Update is available.",
    "Customize and control Chromium. Something needs your attention - click for details.",
    "Customize and control Chromium. Set Chromium as your default.",
    "Set Chromium as your default",
    "Set Chromium as your default browser",
    "&Open in Chromium",
    "Open Link in New Chromium &tab",
    "Open Link in Chromium Inco&gnito Window",
    "Relaunch to Update &Chromium",
    "Update Chromium",
    "Chromium is out of date",
    "Quit Chromium anyway?",
    "Your Chromium",
    "C&ustomize your Chromium",
    "Customize your Chromium profile",
    "Other Chromium profiles",
    "&Manage Chromium profiles",
    "Other Chromium Profiles",
    "Manage Chromium Profiles",
    "Add Chromium Profile",
    "Sign in to Chromium",
    "Sign Out of Chromium",
    "Remove Account from Chromium",
    "Your account in Chromium",
    "Your Account in Chromium",
    "Chromium history",
    "Open Gemini in Chromium",
    "Close Gemini in Chromium",
    "Toggle Gemini in Chromium",
    "Open Search with Chromium",
    "Search with Chromium",
    "Chromium profile",
)

HEADER = struct.Struct("<IB3xHH")
ENTRY = struct.Struct("<HI")
ALIAS = struct.Struct("<HH")


def read_pack(path: Path) -> dict[int, bytes]:
    """Expand aliases so changing a menu label cannot change an unrelated ID."""
    data = path.read_bytes()
    version, encoding, count, alias_count = HEADER.unpack_from(data)
    if (version, encoding) != (5, 1):
        raise ValueError(f"{path}: expected a UTF-8 GRIT v5 locale pack")
    entries_end = HEADER.size + (count + 1) * ENTRY.size
    payload_start = entries_end + alias_count * ALIAS.size
    entries = list(ENTRY.iter_unpack(data[HEADER.size:entries_end]))
    offsets = [offset for _, offset in entries]
    if (offsets[0] != payload_start or entries[-1] != (0, len(data))
            or offsets != sorted(offsets)):
        raise ValueError(f"{path}: invalid locale pack offsets")
    resources = {
        rid: data[start:offsets[index + 1]]
        for index, (rid, start) in enumerate(entries[:-1])
    }
    for rid, index in ALIAS.iter_unpack(data[entries_end:payload_start]):
        resources[rid] = resources[entries[index][0]]
    if len(resources) != count + alias_count:
        raise ValueError(f"{path}: duplicate resource IDs")
    return resources


def encode_pack(resources: dict[int, bytes]) -> bytes:
    """Write canonical GRIT v5 entries and aliases, ordered by resource ID."""
    unique: dict[bytes, int] = {}
    entries = []
    aliases = bytearray()
    for rid in sorted(resources):
        value = resources[rid]
        if value in unique:
            aliases.extend(ALIAS.pack(rid, unique[value]))
        else:
            unique[value] = len(entries)
            entries.append((rid, value))
    offset = HEADER.size + (len(entries) + 1) * ENTRY.size + len(aliases)
    header = HEADER.pack(5, 1, len(entries), len(aliases) // ALIAS.size)
    index_table = bytearray()
    for rid, value in entries:
        index_table.extend(ENTRY.pack(rid, offset))
        offset += len(value)
    index_table.extend(ENTRY.pack(0, offset))
    return header + index_table + aliases + b"".join(unique)


def brand_locales(directory: Path, app_name: str) -> int:
    """Apply only English-selected menu IDs in every complete or sparse locale."""
    english = directory / "en.lproj/locale.pak"
    reference = read_pack(english)
    # The full and short product names are standalone strings. Intersect with
    # the toolbar label so a rerun also recognizes previously branded packs.
    prefix = b"Customize and control "
    values = set(reference.values())
    names = {v[len(prefix):] for v in values
             if v.startswith(prefix) and b"About &" + v[len(prefix):] in values
             and v[len(prefix):] in values}
    if len(names) != 1:
        raise ValueError(f"{english}: cannot identify the browser menu name")
    old_name = names.pop().decode()
    labels = {label.replace("Chromium", name).encode()
              for label in MENU_LABELS for name in ("Chromium", old_name)}
    menu_ids = {rid for rid, value in reference.items() if value in labels}

    # A few translations spell the product phonetically, retain Google's
    # upstream brand, or put their keyboard mnemonic inside the product name.
    brands = [old_name, app_name, "Chromium", "क्रोमियम", "Çĥrömîûm", "Google Chrome",
              "Chromia", "Chromiu", "Chrome"]
    alternatives = ["&?".join(re.escape(c) for c in brand)
                    for brand in sorted(set(brands), key=len, reverse=True)]
    product = re.compile("|".join(alternatives))

    def substitute(match: re.Match[str]) -> str:
        if match.group() == app_name:
            return app_name
        accelerator = "&" if "&" in match.group() else ""
        return accelerator + app_name

    changed = 0
    # Publish English last so a retry can still discover all source strings.
    translations = set(directory.glob("*.lproj/locale.pak")) - {english}
    for path in [*sorted(translations), english]:
        resources = read_pack(path)
        edits = {}
        for rid in menu_ids.intersection(resources):
            original = resources[rid].decode()
            branded = product.sub(substitute, original)
            if branded != original:
                edits[rid] = branded.encode()
        if edits:
            resources.update(edits)
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
                temporary = Path(tmp.name)
                try:
                    tmp.write(encode_pack(resources))
                    tmp.flush()
                    temporary.chmod(path.stat().st_mode)
                    temporary.replace(path)
                finally:
                    temporary.unlink(missing_ok=True)
            changed += 1
    return changed


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True, help="macOS app bundle")
    parser.add_argument("--app-name", default="Fawn", help="browser display name")
    args = parser.parse_args()
    versions = args.app / "Contents/Frameworks/Chromium Framework.framework/Versions"
    directories = {p.parent.parent.resolve() for p in
                   versions.glob("*/Resources/en.lproj/locale.pak")}
    if not directories:
        parser.error(f"no Chromium English locale pack under {versions}")
    changed = sum(brand_locales(path, args.app_name) for path in sorted(directories))
    print(f"Updated {changed} locale packs for {args.app_name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
