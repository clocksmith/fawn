"""The parked CSL lane stays out of the default build, and its manifest and guide agree."""
import json
import unittest
from bench.lib.document_records import read_document
from pathlib import Path

import jsonschema

ROOT = Path(__file__).resolve().parents[2]


class CslQuarantineTests(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((ROOT / "config/csl-quarantine.json").read_text())

    def test_manifest_and_guide_record_what_was_removed(self):
        schema = json.loads((ROOT / "config/csl-quarantine.schema.json").read_text())
        jsonschema.Draft202012Validator(schema).validate(self.manifest)
        paths = [record["path"] for record in self.manifest["preservedSourceBlobs"]]
        self.assertEqual(len(paths), len(set(paths)))
        for path in paths:
            self.assertFalse((ROOT / path).exists(), path)
        tools, emitter = self.manifest["removedTools"], self.manifest["removedEmitter"]
        self.assertLessEqual(set(emitter["sources"]), set(paths))
        guide = read_document(ROOT / "docs/csl-quarantine.md")
        for fact in [
            tools["removedOn"], tools["lastCommit"], tools["zigVersion"], tools["buildDirectory"],
            tools["buildCommand"], tools["directoryVariable"], *(tool["executable"] for tool in tools["tools"]),
            emitter["removedOn"], emitter["lastCommit"], emitter["testCommand"],
        ]:
            self.assertIn(fact, guide)

    def test_c_sources_are_opt_in_only(self):
        prefix = "runtime/c/compiler/src/csl/"
        self.assertEqual(self.manifest["sourcePrefixes"], [prefix])
        self.assertTrue(any((ROOT / prefix).glob("*.c")))
        self.assertEqual(self.manifest["cOptInTestTarget"], "make -C runtime/c/compiler test-csl")
        makefile = (ROOT / "runtime/c/compiler/Makefile").read_text()
        self.assertIn("\ntest-csl: $(CSL_TEST_BINS)\n", makefile)
        test_rules = [line for line in makefile.splitlines() if line.startswith("test:")]
        self.assertTrue(test_rules)
        for line in test_rules:
            self.assertNotIn("csl", line.lower())
        self.assertNotIn("csl", (ROOT / "runtime/c/compiler/src/sources.txt").read_text().lower())


if __name__ == "__main__":
    unittest.main()
