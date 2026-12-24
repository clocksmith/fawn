"""The parked CSL sources stay present and opt-in. Compiles nothing."""
import json
from pathlib import Path
import unittest

import jsonschema

REPO = Path(__file__).resolve().parents[3]
ZIG = REPO / 'runtime/zig'


class CslQuarantineTests(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((REPO / 'config/csl-quarantine.json').read_text())

    def test_manifest_is_valid_and_sources_are_present(self):
        schema = json.loads((REPO / 'config/csl-quarantine.schema.json').read_text())
        jsonschema.Draft202012Validator(schema).validate(self.manifest)
        paths = [record['path'] for record in self.manifest['preservedSourceBlobs']]
        self.assertTrue(paths)
        self.assertEqual(len(paths), len(set(paths)))
        prefixes = tuple(self.manifest['sourcePrefixes'])
        for path in paths:
            self.assertTrue((REPO / path).is_file(), path)
            self.assertTrue(path.startswith(prefixes) or path in self.manifest['sourceFiles'], path)

    def test_zig_build_is_opt_in(self):
        build = (ZIG / 'build.zig').read_text()
        gate = '"enable-csl", "Explicitly enable quarantined CSL compiler and tools") orelse false)) return;'
        self.assertIn(gate, build)
        before, after = build.split(gate)
        for step in self.manifest['buildSteps']:
            self.assertIn(f'.step = "{step}"', before)
        for call in ('b.step(', 'addExecutable(', 'addTest('):
            self.assertNotIn(call, before)
            self.assertIn(call, after)
        self.assertNotIn('getInstallStep', build)
        self.assertNotIn('b.installArtifact', build)

    def test_c_csl_sources_are_opt_in_only(self):
        prefix = 'runtime/c/compiler/src/csl/'
        self.assertIn(prefix, self.manifest['sourcePrefixes'])
        self.assertTrue(any((REPO / prefix).glob('*.c')))
        self.assertEqual(self.manifest['cOptInTestTarget'], 'make -C runtime/c/compiler test-csl')
        makefile = (REPO / 'runtime/c/compiler/Makefile').read_text()
        self.assertIn('\ntest-csl: $(CSL_TEST_BINS)\n', makefile)
        test_rules = [line for line in makefile.splitlines() if line.startswith('test:')]
        self.assertTrue(test_rules)
        for line in test_rules:
            self.assertNotIn('csl', line.lower())
        self.assertNotIn('csl', (REPO / 'runtime/c/compiler/src/sources.txt').read_text().lower())

    def test_facades_gate_csl_imports(self):
        for relative in ('src/compiler/wgsl/mod.zig', 'src/compiler/tsir/mod.zig'):
            source = (ZIG / relative).read_text()
            self.assertIn('@import("build_options").enable_csl', source)
            for line in source.splitlines():
                if '@import(' in line and ('emit_csl' in line or 'translate_csl' in line):
                    self.assertIn('if (enable_csl)', line)


if __name__ == '__main__':
    unittest.main()
