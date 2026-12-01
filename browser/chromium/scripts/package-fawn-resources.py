#!/usr/bin/env python3
"""Package the unified artwork for file: launch without cross-file module access."""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

RESOURCES = Path(__file__).resolve().parents[1] / 'resources'
REPO = RESOURCES.parents[2]
IMPORT = re.compile(r"(\bfrom\s*|\bimport\s*)(['\"])(\./[^'\"]+)\2")


def source_identity() -> dict:
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPO, text=True).strip()
    status = subprocess.check_output(
        ['git', 'status', '--porcelain', '--', 'browser/chromium/resources',
         'browser/chromium/scripts/package-fawn-resources.py'], cwd=REPO, text=True)
    return {'sourceRevision': revision, 'sourceDirty': bool(status)}


def asset_record(output: Path, relative: Path) -> dict:
    content = (output / relative).read_bytes()
    return {'path': relative.as_posix(), 'bytes': len(content),
            'sha256': hashlib.sha256(content).hexdigest()}


def add_build_details(html: str, identity: dict) -> str:
    adapter = '<p id="adapter">Connecting to your GPU…</p>'
    if adapter not in html:
        raise ValueError('GPU status anchor missing in the Fawn start page')
    revision = identity['sourceRevision'][:12]
    dirty = ' (includes local source changes)' if identity['sourceDirty'] else ''
    details = (
        f'<p id="fawn-build-info">Page source <code>{revision}</code>{dirty}. '
        '<a href="./fawn-build.json">Asset hashes</a></p>'
        '<p>Fawn defaults to Doe. Dawn is selected at launch and uses a separate browser '
        'profile. Open <code>chrome://version</code> to inspect launch options.</p>'
    )
    return html.replace(adapter, adapter + '\n      ' + details, 1)


def package(output: Path) -> None:
    if output.resolve() == RESOURCES.resolve():
        raise ValueError('Package output must differ from authored resources')
    modules: dict[str, str] = {}

    def visit(name: str) -> None:
        if name in modules:
            return
        if Path(name).name != name or not name.startswith('fawn-') or not name.endswith('.js'):
            raise ValueError(f'Unexpected artwork module: {name}')
        source = (RESOURCES / name).read_text()
        modules[name] = ''

        def resolve(match: re.Match[str]) -> str:
            dependency = match[3][2:]
            visit(dependency)
            return match[1] + match[2] + dependency + match[2]

        linked = IMPORT.sub(resolve, source)
        modules[name] = 'data:text/javascript;base64,' + base64.b64encode(linked.encode()).decode()

    visit('fawn-cycle.js')
    html = (RESOURCES / 'fawn-cycle.html').read_text()
    html = html.replace('<script src="./fawn-formation.js"></script>',
                        '<script>\n' + (RESOURCES / 'fawn-formation.js').read_text() + '</script>')
    entry = '<script type="module" src="./fawn-cycle.js"></script>'
    if entry not in html:
        raise ValueError('Unified artwork module entry is missing')
    html = html.replace(entry, '<script type="importmap">' + json.dumps({'imports': modules})
                        + '</script>\n<script type="module">import "fawn-cycle.js";</script>')
    identity = source_identity()
    dreamvision = RESOURCES / 'dreamvision'
    assets = [Path('fawn-cycle.html'), Path('fawn-icon.svg'), Path('fawn-ui.css')]
    for name in json.loads((dreamvision / 'package-assets.json').read_text()):
        asset = Path(name)
        if asset.is_absolute() or '..' in asset.parts:
            raise ValueError(f'Invalid Dreamvision asset path: {name}')
        relative = Path('dreamvision') / asset
        (output / relative).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(RESOURCES / relative, output / relative)
        assets.append(relative)
    output.mkdir(parents=True, exist_ok=True)
    (output / 'fawn-cycle.html').write_text(add_build_details(html, identity))
    for name in ('fawn-icon.svg', 'fawn-ui.css'):
        shutil.copy2(RESOURCES / name, output / name)
    obsolete = ['fawn-start.html', 'fawn-heavy-particles.html', 'fawn-image-lab.html',
                'fawn-magnetic-fluids.html', 'fawn-prismatic-fluids.html', 'fawn-shaders.js',
                'fawn-formation.js', *modules]
    for name in obsolete:
        (output / name).unlink(missing_ok=True)
    provenance = {
        'schema': 'fawn.start-page-build/v1',
        **identity,
        'assets': [asset_record(output, relative) for relative in sorted(assets)],
    }
    (output / 'fawn-build.json').write_text(json.dumps(provenance, indent=2) + '\n')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    package(parser.parse_args().output)


if __name__ == '__main__':
    main()
