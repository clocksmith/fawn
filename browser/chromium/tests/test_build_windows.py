"""Exercise real patch admission, Windows batch quoting, and provider closure."""
from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

OWNER = Path(__file__).resolve().parents[1] / 'scripts/build-windows.py'
spec = importlib.util.spec_from_file_location('build_windows', OWNER)
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class WindowsBuilderTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix='fawn windows ')
        self.root = Path(self.temp.name)
        self.lane = self.root / 'lane'
        (self.lane / 'patches').mkdir(parents=True)
        self.src = self.root / 'src'
        self.roots = (self.src, self.src / 'third_party/dawn')
        self.pins = []
        for root, name in zip(self.roots, ('chromium', 'dawn')):
            root.mkdir(parents=True)
            self.git(root, 'init', '-q')
            self.git(root, 'config', 'user.name', 'Fixture')
            self.git(root, 'config', 'user.email', 'fixture@example.invalid')
            self.git(root, 'config', 'core.autocrlf', 'false')
            (root / 'value').write_text('before\n', encoding='utf-8', newline='\n')
            self.git(root, 'add', 'value')
            self.git(root, 'commit', '-qm', 'Fixture')
            self.pins.append(self.git(root, 'rev-parse', 'HEAD').strip())
            (self.lane / f'patches/{name}-doe-runtime.patch').write_text(
                'diff --git a/value b/value\n--- a/value\n+++ b/value\n@@ -1 +1 @@\n-before\n+after\n',
                encoding='utf-8', newline='\n')

    def tearDown(self) -> None:
        self.temp.cleanup()

    @staticmethod
    def git(root: Path, *args: str) -> str:
        return subprocess.check_output(['git', '-C', str(root), *args], text=True)

    def test_second_revision_mismatch_preserves_first_tree(self) -> None:
        with self.assertRaisesRegex(ValueError, 'source revision mismatch'):
            build.patch_plan(self.src, self.lane, (self.pins[0], '0' * 40))
        self.assertEqual((self.src / 'value').read_text(), 'before\n')

    def test_second_conflict_preserves_first_tree(self) -> None:
        (self.roots[1] / 'value').write_text('unrelated\n')
        with self.assertRaises(subprocess.CalledProcessError):
            build.patch_plan(self.src, self.lane, tuple(self.pins))
        self.assertEqual((self.src / 'value').read_text(), 'before\n')

    def test_applied_pair_is_idempotent(self) -> None:
        pending = build.patch_plan(self.src, self.lane, tuple(self.pins))
        self.assertEqual(len(pending), 2)
        for root, patch in pending:
            self.git(root, 'apply', str(patch))
        self.assertEqual(build.patch_plan(self.src, self.lane, tuple(self.pins)), [])

    def test_full_tracked_diff_binds_changes_outside_patch(self) -> None:
        extra = self.src / 'extra'
        extra.write_text('original\n')
        self.git(self.src, 'add', 'extra')
        self.git(self.src, 'commit', '-qm', 'Extra tracked input')
        evidence = self.root / 'evidence'
        evidence.mkdir()
        before = build.source_diffs(self.src, evidence, 'before')
        extra.write_text('unmanaged change\n')
        after = build.source_diffs(self.src, evidence, 'after')
        self.assertNotEqual(before[0]['sha256'], after[0]['sha256'])
        self.assertIn(b'unmanaged change', (evidence / 'after-chromium.diff').read_bytes())

    def test_provider_dependencies_checked_before_copy(self) -> None:
        native, out = self.root / 'native', self.root / 'out'
        native.mkdir()
        out.mkdir()
        (native / build.RUNTIME_FILES[0]).write_bytes(b'fixture')
        with self.assertRaisesRegex(ValueError, 'missing built provider dependency'):
            build.copy_runtime(native, out)
        self.assertEqual(list(out.iterdir()), [])
        for name in build.RUNTIME_FILES:
            (native / name).write_bytes(name.encode())
        browser_dxc = out / "dxcompiler.dll"
        browser_dxc.write_bytes(b"canonical browser compiler")
        records = build.copy_runtime(native, out)
        self.assertEqual(len(records), len(build.RUNTIME_FILES))
        for name in build.RUNTIME_FILES:
            self.assertEqual((native / name).read_bytes(), (out / "lib/doe" / name).read_bytes())
        self.assertEqual(browser_dxc.read_bytes(), b"canonical browser compiler")
        self.assertTrue(all(Path(row["path"]).parent == out / "lib/doe" for row in records))

    def test_fawn_icon_replaces_unbranded_main_icon_in_tracked_source(self) -> None:
        target = self.src / build.CHROMIUM_ICON
        target.parent.mkdir(parents=True)
        target.write_bytes(b'\0\0\1\0chromium')
        self.git(self.src, 'add', str(build.CHROMIUM_ICON))
        self.git(self.src, 'commit', '-qm', 'Unbranded icon')
        record = build.install_fawn_icon(self.src)
        self.assertEqual(target.read_bytes(), build.FAWN_ICON.read_bytes())
        self.assertEqual(record['sha256'], build.digest(build.FAWN_ICON))
        evidence = self.root / 'evidence'
        evidence.mkdir()
        build.source_diffs(self.src, evidence, 'patched')
        self.assertIn(b'chromium.ico', (evidence / 'patched-chromium.diff').read_bytes())
        self.assertEqual(build.install_fawn_icon(self.src), record)

    def test_fawn_icon_requires_icon_bytes_and_upstream_target(self) -> None:
        with self.assertRaisesRegex(ValueError, 'unbranded main icon'):
            build.install_fawn_icon(self.src)
        fake = self.root / 'fake.ico'
        fake.write_bytes(b'PNG')
        with self.assertRaisesRegex(ValueError, 'not a Windows icon'):
            build.install_fawn_icon(self.src, fake)

    def _install_upstream_webgpu_header(self) -> Path:
        policy = build.REPO / 'config/webgpu-abi-source.json'
        source = json.loads(policy.read_text(encoding='utf-8'))['source']
        target = self.src / build.DAWN_UPSTREAM_WEBGPU_HEADER
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes((build.REPO / source['path']).read_bytes())
        return target

    def test_stage_doe_headers_check_and_stage_idempotent(self) -> None:
        self._install_upstream_webgpu_header()
        staging = self.src / build.DAWN_DOE_STAGING_DIR
        checked = build.stage_doe_headers(self.src, check_only=True)
        self.assertEqual(len(checked), len(build.DOE_HEADER_FILES) + 1)
        self.assertFalse(staging.exists())
        staged = build.stage_doe_headers(self.src, check_only=False)
        self.assertEqual(staged, checked)
        for name in (*build.DOE_HEADER_FILES, build.DOE_MANIFEST_HEADER):
            self.assertTrue((staging / name).is_file())
        manifest_text = (staging / build.DOE_MANIFEST_HEADER).read_text(encoding='utf-8')
        self.assertIn('DOE_WEBGPU_ABI_MANIFEST', manifest_text)
        mtime_before = (staging / build.DOE_MANIFEST_HEADER).stat().st_mtime_ns
        restaged = build.stage_doe_headers(self.src, check_only=False)
        self.assertEqual(restaged, staged)
        self.assertEqual((staging / build.DOE_MANIFEST_HEADER).stat().st_mtime_ns, mtime_before)

    def test_stage_doe_headers_refuses_divergent_existing_header(self) -> None:
        self._install_upstream_webgpu_header()
        build.stage_doe_headers(self.src, check_only=False)
        target = self.src / build.DAWN_DOE_STAGING_DIR / build.DOE_HEADER_FILES[0]
        target.write_text('/* stale */\n', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'staged Doe header differs from this checkout'):
            build.stage_doe_headers(self.src, check_only=True)
        with self.assertRaisesRegex(ValueError, 'staged Doe header differs from this checkout'):
            build.stage_doe_headers(self.src, check_only=False)
        self.assertEqual(target.read_text(encoding='utf-8'), '/* stale */\n')

    def test_stage_doe_headers_refuses_missing_or_newer_upstream_header(self) -> None:
        with self.assertRaisesRegex(ValueError, 'missing Dawn upstream webgpu.h'):
            build.stage_doe_headers(self.src, check_only=True)
        header = self._install_upstream_webgpu_header()
        header.write_text(
            header.read_text(encoding='utf-8')
            + '\ntypedef struct WGPUFutureUpstreamOnlyStruct {\n    uint32_t value;\n}'
            + ' WGPUFutureUpstreamOnlyStruct WGPU_STRUCTURE_ATTRIBUTE;\n',
            encoding='utf-8',
        )
        with self.assertRaises(subprocess.CalledProcessError):
            build.stage_doe_headers(self.src, check_only=True)
        self.assertFalse((self.src / build.DAWN_DOE_STAGING_DIR).exists())

    def test_stage_doe_headers_refuses_non_directory_staging_path(self) -> None:
        self._install_upstream_webgpu_header()
        staging = self.src / build.DAWN_DOE_STAGING_DIR
        staging.parent.mkdir(parents=True, exist_ok=True)
        staging.write_text('not a dir\n', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'staged Doe header directory is invalid'):
            build.stage_doe_headers(self.src, check_only=True)
        with self.assertRaisesRegex(ValueError, 'staged Doe header directory is invalid'):
            build.stage_doe_headers(self.src, check_only=False)

    def test_cmd_metacharacters_rejected(self) -> None:
        for bad in ('a&b', '%PATH%', '!bad!', 'a|b', 'a^b', 'a\nb', 'a"b'):
            with self.assertRaises(ValueError):
                build.batch_command(Path('safe.bat'), [bad])

    @unittest.skipUnless(os.name == 'nt', 'real Windows cmd control')
    def test_actual_batch_in_directory_with_spaces(self) -> None:
        script = self.root / 'command fixture.bat'
        script.write_text('@echo off\r\n@echo %~1\r\n', newline='')
        result = subprocess.check_output(build.batch_command(script, ['argument with spaces']), text=True)
        self.assertEqual(result.strip(), 'argument with spaces')


if __name__ == '__main__':
    unittest.main()
