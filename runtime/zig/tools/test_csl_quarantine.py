"""Source-bound optional CSL controls; not a Zig compiler execution claim."""
import json
import unittest
import jsonschema

from check_test_reachability import quarantined_csl_source
from generate_test_suites import INVENTORY_PATH, ROOT, _validate, generate


class CslQuarantineTests(unittest.TestCase):
    def setUp(self):
        self.inventory = json.loads(INVENTORY_PATH.read_text())

    def test_inventory_preserves_explicit_csl_suite_and_native_roots(self):
        self.assertEqual(_validate(self.inventory), [])
        suites = self.inventory['suites']
        native = {entry['path'] for entry in suites['wgsl']['entries']}
        optional = {entry['path'] for entry in suites['csl']['entries']}
        self.assertEqual(suites['csl']['output'], 'test_suite_csl.zig')
        self.assertIn('tests/wgsl/tsir_emit_csl_test.zig', optional)
        self.assertIn('tests/wgsl/translation_facade_test.zig', native)
        for path in native:
            self.assertNotIn('/emit/csl/', path)
            self.assertNotIn('emit_csl_', path)
            self.assertNotIn('mod_cslc_', path)
        for name in ['tsir_pipeline', 'tsir_emit_backend_skeleton', 'tsir_emit_kernel_body']:
            path = f'tests/wgsl/{name}_test.zig'
            self.assertIn(path, native)
            self.assertIn(path, optional)
        for suite in suites.values():
            self.assertNotIn('csl', suite.get('includes', []))

    def test_quarantine_manifest_is_valid_and_records_the_removed_tools(self):
        repository = ROOT.parents[1]
        manifest = json.loads((repository / 'config/csl-quarantine.json').read_text())
        schema = json.loads((repository / 'config/csl-quarantine.schema.json').read_text())
        jsonschema.Draft202012Validator(schema).validate(manifest)
        paths = [record['path'] for record in manifest['preservedSourceBlobs']]
        self.assertEqual(len(paths), len(set(paths)))
        self.assertTrue(paths)
        for path in manifest['sourceFiles']:
            self.assertIn(path, paths)
            self.assertTrue((repository / path).is_file(), path)
            self.assertTrue(quarantined_csl_source(path.removeprefix('runtime/zig/')))
        for path in set(paths) - set(manifest['sourceFiles']):
            self.assertFalse((repository / path).exists(), path)
        removed = manifest['removedTools']
        build = (ROOT / 'build.zig').read_text()
        self.assertIn('b.option(bool, "enable-csl", ', build)
        self.assertIn('if (enable_csl) {', build)
        for tool in removed['tools']:
            self.assertNotIn(f'"{tool["buildStep"]}"', build)
            self.assertNotIn(f'"{tool["executable"]}"', build)
        guide = (repository / 'docs/csl-quarantine.md').read_text()
        for fact in [removed['removedOn'], removed['lastCommit'], removed['zigVersion'],
                     removed['buildDirectory'], removed['buildCommand'], removed['directoryVariable'],
                     *(tool['executable'] for tool in removed['tools'])]:
            self.assertIn(fact, guide)

    def test_c_csl_sources_are_quarantined_and_opt_in_only(self):
        repository = ROOT.parents[1]
        manifest = json.loads((repository / 'config/csl-quarantine.json').read_text())
        prefix = 'runtime/c/compiler/src/csl/'
        self.assertIn(prefix, manifest['sourcePrefixes'])
        self.assertTrue(any((repository / prefix).glob('*.c')))
        self.assertEqual(manifest['cOptInTestTarget'], 'make -C runtime/c/compiler test-csl')
        makefile = (repository / 'runtime/c/compiler/Makefile').read_text()
        self.assertIn('\ntest-csl: $(CSL_TEST_BINS)\n', makefile)
        test_rules = [line for line in makefile.splitlines() if line.startswith('test:')]
        self.assertTrue(test_rules)
        for line in test_rules:
            self.assertNotIn('csl', line.lower())
        sources = (repository / 'runtime/c/compiler/src/sources.txt').read_text()
        self.assertNotIn('csl', sources.lower())

    def test_generated_roots_are_current(self):
        for path, content in generate(self.inventory).items():
            self.assertEqual(path.read_text(), content, str(path))

    def test_reachability_excludes_only_csl_owners(self):
        for path in ['src/compiler/tsir/emit_csl.zig',
                     'src/compiler/tsir/emit_csl_f16_pack.zig']:
            self.assertTrue(quarantined_csl_source(path))
        for path in ['src/compiler/tsir/planner.zig',
                     'src/compiler/tsir/emit_kernel_body.zig',
                     'src/compiler/wgsl/frontend/sema.zig',
                     'src/backend/vulkan/mod.zig']:
            self.assertFalse(quarantined_csl_source(path))

    def test_facades_gate_actual_csl_imports(self):
        source = (ROOT / 'src/compiler/tsir/mod.zig').read_text()
        self.assertIn('@import("build_options").enable_csl', source)
        for line in source.splitlines():
            if '@import(' in line and 'emit_csl' in line:
                self.assertIn('if (enable_csl)', line)
        for relative in ['src/compiler/mod.zig', 'src/compiler/wgsl/mod.zig']:
            self.assertNotIn('csl', (ROOT / relative).read_text().lower(), relative)


if __name__ == '__main__':
    unittest.main()
