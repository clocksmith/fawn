"""Make the practice speech with this Mac's own voices. Silent: nothing is played.
Usage: python3 make_speech.py OUT_FOLDER     (needs macOS and swiftc)"""
import json, pathlib, subprocess, sys
here = pathlib.Path(__file__).parent; out = pathlib.Path(sys.argv[1]).resolve(); out.mkdir(parents=True, exist_ok=True)
C = json.loads((here / 'set.json').read_text()); tool = out / 'speak'
subprocess.run(['swiftc', '-O', here / 'speak.swift', '-o', tool], check=True)
ids = {}
for line in subprocess.run([tool, '--voices'], capture_output=True, text=True, check=True).stdout.splitlines():
    key, name, lang, _ = [x.strip() for x in line.split('|')]; ids[f'{name}-{lang[3:]}'] = key
missing = [v for v in C['build'] + C['check'] if v not in ids]
if missing: sys.exit(f'This Mac lacks these voices: {missing}')
jobs = [dict(voice=ids[v], text=t, out=str(out / f'{g}{i}.{v}')) for v in C['build'] for g, L in (('T', C['talk']), ('P', C['phrases'])) for i, t in enumerate(L)]
jobs += [dict(voice=ids[v], text=c + t, out=str(out / f'P{i}.{v}.{k}')) for v in C['check'] for i, t in enumerate(C['phrases']) for k, c in enumerate(C['carriers'])]
parts = []
for k in range(3):
    f = out / f'jobs{k}.json'; f.write_text(json.dumps(jobs[k::3])); parts.append(subprocess.Popen([tool, f]))
if any(p.wait() for p in parts): sys.exit('Speech generation failed')
lost = [j['out'] for j in jobs if not pathlib.Path(j['out'] + '.json').exists()]
if lost: sys.exit(f'{len(lost)} clips are missing')
print(len(jobs), 'clips')
