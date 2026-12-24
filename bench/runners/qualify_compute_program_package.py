"""Install the same retained npm artifacts and exercise each controlled host."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import jsonschema

from bench.gates.compute_program_gate import digest

ROOT = Path(__file__).resolve().parents[2]


def validate_process_result(
    result: subprocess.CompletedProcess[str], label: str,
) -> None:
    """Reject failed processes and native validation errors before qualification."""
    if result.returncode:
        raise ValueError(f'{label}: exit {result.returncode}; see retained stdout/stderr')
    for stream, text in [('stdout', result.stdout), ('stderr', result.stderr)]:
        for line in text.splitlines():
            if line.startswith('Validation Error:') or 'SYNC-HAZARD' in line:
                raise ValueError(
                    f'{label}: Vulkan validation error in {stream}; '
                    'see retained stdout/stderr'
                )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--node', required=True)
    parser.add_argument('--bun', required=True)
    parser.add_argument('--electron', required=True)
    parser.add_argument('--platform-package', choices=['doe-gpu-linux-x64', 'doe-gpu-darwin-arm64'], required=True)
    parser.add_argument('--lifecycle-cycles', type=int, required=True)
    parser.add_argument('--timeout-ms', type=int, required=True)
    args = parser.parse_args()
    if args.lifecycle_cycles < 3 or args.timeout_ms <= 0:
        parser.error('Require lifecycle-cycles >= 3 and timeout-ms > 0')
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    shutil.copyfile(Path(__file__), output / 'qualifier.py')
    identity_helper = output / 'installed-native-provider.js'
    shutil.copyfile(ROOT / 'packages/doe-gpu/test/lib/installed-native-provider.js', identity_helper)
    report = {'schemaVersion': 2, 'kind': 'compute_program_package_qualification',
              'status': 'running', 'error': None, 'packages': [], 'hosts': [], 'artifacts': [],
              'lifecycleCycles': args.lifecycle_cycles, 'timeoutMs': args.timeout_ms,
              'claimStatus': 'diagnostic', 'installation': 'retained-local-tarballs-with-install-scripts',
              'limits': ['Local candidate, not registry publication or release admission',
                         'Electron main process only; no renderer or Chromium provider substitution',
                         'Explicit device destruction tests recovery; no forced driver loss']}
    environment = {key: value for key, value in os.environ.items()
                   if not key.startswith('DOE_') and key not in ('NODE_PATH', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE')}

    def run(command: list[str], cwd: Path, label: str, extra: dict[str, str] | None = None) -> str:
        try:
            result = subprocess.run(command, cwd=cwd, env={**environment, **(extra or {})},
                                    capture_output=True, text=True, check=False, timeout=args.timeout_ms / 1000)
        except subprocess.TimeoutExpired as error:
            for stream in ['stdout', 'stderr']:
                value = getattr(error, stream) or ''
                if isinstance(value, bytes):
                    value = value.decode('utf-8', errors='replace')
                (output / f'{label}.{stream}').write_text(value)
            raise
        (output / f'{label}.stdout').write_text(result.stdout)
        (output / f'{label}.stderr').write_text(result.stderr)
        validate_process_result(result, label)
        return result.stdout

    try:
        tarballs = []
        for name in ['doe-gpu', args.platform_package]:
            manifest = json.loads(run(['npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', str(output)],
                                      ROOT / 'packages' / name, f'pack-{name}'))[0]
            path = output / manifest['filename']
            tarballs.append(str(path))
            report['packages'].append({'path': path.name, 'hash': digest(path)})
        fixtures = ROOT / 'packages/doe-gpu/test/fixtures'
        for host in ['node', 'bun', 'electron']:
            executable = Path(shutil.which(getattr(args, host)) or getattr(args, host)).resolve()
            with tempfile.TemporaryDirectory(prefix=f'doe-program-{host}-') as directory:
                scratch = Path(directory)
                (scratch / 'package.json').write_text(json.dumps({'name': 'doe-retained-program-qualification',
                                                                 'private': True, 'type': 'module', 'main': 'entry.mjs'}))
                run(['npm', 'install', '--offline', '--omit=optional', '--no-audit', '--no-fund', *tarballs], scratch, f'{host}-install')
                examples = scratch / 'node_modules/doe-gpu/examples'
                example = examples / f'{host}-first-kernel.mjs'
                shutil.copyfile(example, output / example.name)
                shutil.copyfile(examples / 'first-kernel.js', output / 'first-kernel.js')
                (scratch / 'entry.mjs').write_text(f"await import('./node_modules/doe-gpu/examples/{example.name}');\n")
                first_launch = ['--headless', '--no-sandbox', '--disable-gpu', str(scratch)] if host == 'electron' else [str(example)]
                first = json.loads(run([str(executable), *first_launch], scratch, f'{host}-first-kernel'))
                first_library = Path(first['provider']['doeLibraryPath'])
                if (first['runtimeHost'] != host or first['result']['output'] != list(range(2, 17, 2))
                        or not first['provider']['doeNative'] or first['provider']['loaded'] is not True
                        or not first_library.is_relative_to(scratch / 'node_modules' / args.platform_package)):
                    raise ValueError(f'{host}: shipped first-kernel example failed identity or output validation')
                first_library_hash = digest(first_library)
                shutil.copyfile(fixtures / 'native-release-candidate.mjs', scratch / 'candidate.mjs')
                shutil.copyfile(fixtures / 'native-clean-install-lifecycle.mjs', scratch / 'lifecycle.mjs')
                replacements = {'../../src/native.js': 'doe-gpu/native',
                                '../../examples/live-simulation/': './node_modules/doe-gpu/examples/live-simulation/',
                                '../../src/bun.js': 'doe-gpu',
                                '../../src/compute-program.js': 'doe-gpu/compute-program',
                                '../../src/vendor/webgpu/webgpu-constants.js': 'doe-gpu/native'}
                for source in ['runtime/c/backends/vulkan/reference/vk_timestamp_normalize.wgsl',
                               'config/vulkan-timestamp-policy.json']:
                    shutil.copyfile(ROOT / source, scratch / Path(source).name)
                    shutil.copyfile(ROOT / source, output / Path(source).name)
                    replacements[f'../../../../{source}'] = f'./{Path(source).name}'
                regressions = [('commands', 'native-command-ownership'),
                               ('one-shot', 'one-shot-resources'),
                               ('reflection', 'native-reflection'),
                               ('rendering', 'native-render-ownership'),
                               ('plans', 'compute-program'), ('timestamps', 'timestamp-query'),
                               ('normalization', 'timestamp-normalization')]
                if args.platform_package == 'doe-gpu-linux-x64':
                    regressions.append(('resources', 'native-resource-retention'))
                if host == 'node':
                    regressions.append(('live-simulation', 'live-simulation'))
                    if args.platform_package == 'doe-gpu-linux-x64':
                        regressions.append(('concurrent-devices', 'native-concurrent-devices'))
                helper = (ROOT / 'packages/doe-gpu/test/integration/native-addon-test-helper.js').read_text()
                for original, replacement in replacements.items():
                    helper = helper.replace(original, replacement)
                (scratch / 'native-addon-test-helper.js').write_text(helper)
                (output / 'native-addon-test-helper.js').write_text(helper)
                for fixture, name in regressions:
                    regression = (ROOT / f'packages/doe-gpu/test/integration/test-integration-{name}.js').read_text()
                    for before, after in replacements.items():
                        regression = regression.replace(before, after)
                    (scratch / f'{fixture}.mjs').write_text(regression)
                for fixture in ['candidate', 'lifecycle', *(fixture for fixture, _ in regressions)]:
                    entry = f"await import('./{fixture}.mjs');\n"
                    if host == 'electron':
                        entry = "try {\n" + entry + "(await import('electron')).app.exit(0);\n} catch (error) { console.error(error); (await import('electron')).app.exit(1); }\n"
                    (scratch / 'entry.mjs').write_text(entry)
                    shutil.copyfile(scratch / f'{fixture}.mjs', output / f'{host}-{fixture}.mjs')
                    shutil.copyfile(scratch / 'entry.mjs', output / f'{host}-{fixture}-entry.mjs')
                    launch = ['--headless', '--no-sandbox', '--disable-gpu', str(scratch)] if host == 'electron' else [str(scratch / 'entry.mjs')]
                    text = run([str(executable), *launch], scratch, f'{host}-{fixture}',
                               {'DOE_NATIVE_RELEASE_CANDIDATE_RUNTIME': host, 'DOE_NATIVE_LIFECYCLE_RUNTIME': host,
                                'DOE_NATIVE_LIFECYCLE_CYCLES': str(args.lifecycle_cycles)})
                    if fixture == 'plans' and args.platform_package == 'doe-gpu-linux-x64':
                        (scratch / 'entry.mjs').write_text("process.argv.push('--timestamps');\n" + entry)
                        shutil.copyfile(scratch / 'entry.mjs', output / f'{host}-plans-timed-entry.mjs')
                        run([str(executable), *launch], scratch, f'{host}-plans-timed')
                    if host == 'bun' and fixture == 'timestamps':
                        ffi_entry = scratch / 'timestamps-ffi-entry.mjs'
                        ffi_entry.write_text("process.argv.push('--bun-ffi');\n" + entry)
                        shutil.copyfile(ffi_entry, output / 'bun-timestamps-ffi-entry.mjs')
                        run([str(executable), str(ffi_entry)], scratch, 'bun-timestamps-ffi',
                            {'DOE_BUN_WEBGPU_BACKEND': 'ffi'})
                    if fixture == 'candidate':
                        candidate = json.loads(text)
                        receipt = candidate['receipt']
                        if not candidate['ok'] or not candidate['validation']['valid'] or receipt['status'] != 'pass':
                            raise ValueError(f'{host}: governed provider qualification failed')
                        if candidate['output'] != list(range(2, 17, 2)) or receipt['checkpoint'] != 'release-complete':
                            raise ValueError(f'{host}: output or teardown failed')
                    if fixture == 'lifecycle':
                        lifecycle = json.loads(text)
                        provider = lifecycle['provider']
                        library = Path(provider['doeLibraryPath'])
                        if not library.is_relative_to(scratch / 'node_modules' / args.platform_package):
                            raise ValueError(f'{host}: native library escaped clean install')
                        identity_script = (
                            f"import {{assertInstalledNativeProvider}} from {json.dumps(identity_helper.as_uri())};"
                            "console.log(JSON.stringify(assertInstalledNativeProvider(JSON.parse(process.argv[1]),process.argv[2])));"
                        )
                        run([str(Path(shutil.which(args.node) or args.node).resolve()), '--input-type=module',
                             '-e', identity_script, json.dumps(provider),
                             str(scratch / 'node_modules' / args.platform_package)],
                            scratch, f'{host}-installed-identity')
                        if digest(library) != first_library_hash:
                            raise ValueError(f'{host}: example and lifecycle loaded different native libraries')
                report['hosts'].append({'host': host, 'executable': str(executable), 'executableHash': digest(executable),
                                        'libraryHash': digest(library), 'status': 'passed'})
                print(f'qualified retained package: {host}', flush=True)
        if len({host['libraryHash'] for host in report['hosts']}) != 1:
            raise ValueError('Runtime hosts loaded different native libraries')
        report['status'] = 'passed'
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        report['status'] = 'failed'
        report['error'] = str(error)
    finally:
        report['artifacts'] = [{'path': path.name, 'hash': digest(path)} for path in sorted(output.iterdir()) if path.is_file()]
        schema = json.loads((ROOT / 'config/compute-program-package.schema.json').read_text())
        jsonschema.Draft202012Validator(schema).validate(report)
        (output / 'summary.json').write_text(json.dumps(report, indent=2, sort_keys=True) + '\n')
    print(json.dumps({'status': report['status'], 'error': report['error'], 'summary': str(output / 'summary.json')}))
    return int(report['status'] != 'passed')


if __name__ == '__main__':
    raise SystemExit(main())
