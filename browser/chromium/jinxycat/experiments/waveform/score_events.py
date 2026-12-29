"""Paired development event screen. Alignment, labels and diagnostic oracles live here only."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import subprocess

import numpy as np
import torch

from acoustics import HOP, PHONES, HORIZONS, features
from slow import Slow, CLASSES, CONTEXT
from render import spectral, synthesize
from unseen import ROOT

HERE = Path(__file__).resolve().parent


def language(root):
    # Train an interpolated phone transition model at each lead on training alignments only.
    counts = {ms: np.zeros((CLASSES, CLASSES)) for ms in (100, 250)}
    means = np.zeros((CLASSES, 83))
    freq = np.zeros(CLASSES)
    for path in sorted((root/'labels/train').glob('*.json')):
        rows = sorted(json.loads(path.read_text())['phones'])
        if not rows:
            continue
        mel = np.load(root/'features/train'/path.with_suffix('.npy').name, mmap_mode='r')
        starts = np.array([a for a, *_ in rows])
        for a, b, ph, _ in rows:
            y = PHONES.index(ph)
            idx = a // HOP + 1
            if idx >= len(mel):
                continue
            means[y] += mel[idx]
            freq[y] += 1
            for ms, table in counts.items():
                cut = a-ms*16
                i = starts.searchsorted(cut)-1
                last = PHONES.index(rows[i][2]) if i >= 0 and cut-rows[i][1] < 4800 else 0
                table[last, y] += 1
    means /= np.maximum(freq[:, None], 1)
    means[0, :81] = -2.6
    prior = (freq+1)/(freq.sum()+CLASSES)
    return means, prior, {ms:(table+30*prior)/(table.sum(1, keepdims=True)+30)
                          for ms, table in counts.items()}


def score(y, pred, truth, prob=None):
    energy = float(y @ y)
    error = float((y-pred) @ (y-pred))
    r = dict(energy=energy, error=error, mr=spectral(pred, y))
    if prob is not None:
        r.update(correct=int(prob.argmax() == truth), nll=-float(np.log(max(prob[truth], 1e-30))))
    return r


def summarize(rows):
    result = {}
    for name in rows[0]['scores']:
        data = [r['scores'][name] for r in rows]
        energy = np.array([r['energy'] for r in data])
        error = np.array([r['error'] for r in data])
        used = energy > 640e-6
        out = {'n':len(data), 'active':int(used.sum())}
        if used.any():
            reduction = 100*(1-error[used]/energy[used])
            out.update(p50=float(np.median(reduction)), pooled=100*(1-error[used].sum()/energy[used].sum()),
                       mr=float(np.mean([r['mr'] for r in data if r['energy'] > 640e-6])))
        out['rms'] = float(np.sqrt(error.mean()/640))
        if 'nll' in data[0]:
            out.update(top1=float(np.mean([r['correct'] for r in data])),
                       nll=float(np.mean([r['nll'] for r in data])))
        result[name] = out
    return result


def screen(root):
    torch.set_num_threads(3)
    model = Slow().eval()
    state = torch.load(root/'slow.pt', map_location='cpu', weights_only=True)
    if state['step'] != 600:
        raise ValueError('Use frozen 600-step checkpoint')
    model.load_state_dict(state['state'])
    means, prior, tables = language(root)
    files = sorted((root/'events').glob('*.json'))
    expected = json.loads((root/'labels/mask.json').read_text())['ranges']
    if {p.stem for p in files} != set(expected):
        raise ValueError('Incomplete event set')
    outputs = []
    for path in files:
        events = json.loads(path.read_text())
        key = path.stem
        raw = np.memmap(ROOT/'segments'/(key+'.s16'), dtype='<i2', mode='r')
        mel = np.load(root/'features/dev'/path.with_suffix('.npy').name, mmap_mode='r')
        calls = []
        for e in events:
            j = e['cutoff']
            assert e['key'] == key and j % HOP == 0 and 0 <= e['at']-j-e['ms']*16 < HOP
            calls.append(np.r_[e['ms'],raw[j-1024:j]/32768])
        controls = subprocess.run(['node', HERE/'control.mjs'], check=True, stdout=subprocess.PIPE,
                                  input=np.array(calls, dtype='<f4').tobytes())
        burg = np.frombuffer(controls.stdout, dtype='<f4').reshape(len(events), 3, 640)
        for start in range(0, len(events), 16):
            batch = events[start:start+16]
            ends = [e['cutoff']//HOP for e in batch]
            # Left edge shortened only when all rows have complete context.
            for span in (CONTEXT, 3):
                with torch.no_grad():
                    forecasts = []
                    for end in ends:
                        x = torch.from_numpy(mel[max(0,end-span):end].astype('f'))
                        forecasts.append(model(x[None])[0, -1].numpy())
                for offset, (e, h) in enumerate(zip(batch, forecasts)):
                    cut, ms = e['cutoff'], e['ms']
                    at = cut+ms*16
                    past = calls[start+offset][1:]
                    truth = PHONES.index(e['phone'])
                    y = raw[at:at+640].astype('f')/32768
                    head = h[HORIZONS.index(ms)]
                    probs = torch.softmax(torch.from_numpy(head[:CLASSES]), 0).numpy()
                    pred, _ = synthesize(past, head[CLASSES:-1], ms)
                    if span == 3:
                        e['scores']['short'] = score(y, pred, truth, probs)
                        continue
                    pred_lm = tables[ms][PHONES.index(e['asr']) if e['asr'] in PHONES else 0]
                    now = features(raw[cut-640:cut][None])[0]
                    def template(p):
                        z = p @ means
                        z[80:] = now[80:]
                        return synthesize(past, z, ms)[0]
                    scores = {
                        'slow':score(y, pred, truth, probs),
                        'prior':score(y, template(prior), truth, prior),
                        'asr_lm':score(y, template(pred_lm), truth, pred_lm),
                        'silence':score(y, np.zeros_like(y), truth),
                        'persist':score(y, past[-640:], truth)
                    }
                    for order, pcm in zip((32, 128, 256), burg[start+offset]):
                        scores['burg'+str(order)] = score(y, pcm, truth)
                    # Scorer-only controls. No true phase and no lag search.
                    expected_sound = features(raw[at:at+640][None])[0]
                    oracle = template(np.eye(CLASSES)[truth])
                    a = e['at']-at
                    b = min(640, a+e['duration'])
                    hybrid = template(prior)
                    hybrid[a:b] = oracle[a:b]
                    scores['oracle_ph'] = score(y, hybrid, truth)
                    scores['oracle_prosody'] = score(y, synthesize(past, expected_sound, ms)[0], truth)
                    e['scores'] = scores
        outputs.extend(events)
        print(key, len(events), flush=True)

    groups = defaultdict(list)
    for event in outputs:
        groups[event['kind']+'_'+str(event['ms'])].append(event)
    summary = {name:summarize(group) for name, group in groups.items()}
    primary = groups['new_phoneme_onset_100']
    meetings = sorted({e['key'].split('.')[0] for e in primary})
    def passes(r):
        return (all(r['slow']['top1'] > r[c]['top1'] and r['slow']['nll'] < r[c]['nll']
                    for c in ('prior', 'asr_lm'))
                and all(r['slow']['mr'] < r[c]['mr']
                        for c in ('persist', 'burg32', 'burg128', 'burg256', 'asr_lm')))
    paired = [summarize([e for e in primary if e['key'].split('.')[0] == m]) for m in meetings]
    decision = len(paired)==4 and all(passes(x) for x in paired+[summary['new_phoneme_onset_100']])
    sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
    report = dict(groups=summary, per_meeting=paired, scale=decision, step=state['step'],
                  hashes={str(p.name):sha(p) for p in [root/'slow.pt', HERE/'PLAN.md', HERE/'targets.json',
                                                        ROOT/'split.json', HERE/'score_events.py']})
    (root/'report.json').write_text(json.dumps(report, indent=2, allow_nan=False))
    (root/'paired.json').write_text(json.dumps(outputs, allow_nan=False))
    print('Scale:',decision)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    screen(parser.parse_args().root)
