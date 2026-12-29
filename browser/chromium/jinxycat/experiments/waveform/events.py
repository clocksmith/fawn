"""Scorer-side event selection and bounded, strictly prefix-only ASR control."""
import argparse
import json
from multiprocessing import Pool
from pathlib import Path

import numpy as np

from acoustics import HOP, PHONES, RATE
from unseen import ROOT

VOWELS = set('AA AE AH AO AW AY EH ER EY IH IY OW OY UH UW'.split())


def events(path, index, limit):
    key = path.stem
    own = index[key]['segments']
    others = [span for k, info in index.items()
              if k != key and k.split('.')[0] == key.split('.')[0] for span in info['segments']]
    phones = sorted(json.loads(path.read_text())['phones'])
    groups = {}
    length = (ROOT / 'segments' / (key + '.s16')).stat().st_size // 2

    def add(kind, at, label, width):
        if at >= RATE * 3 and at + 1024 < length:
            groups.setdefault(kind, []).append([at, label, width])

    for i, (a, b, ph, sentence) in enumerate(phones):
        if ph not in PHONES:
            raise ValueError(ph)
        previous = phones[i-1] if i else None
        if previous and previous[3] == sentence and previous[2] != ph and 0 <= a-previous[1] <= 160:
            add('new_phoneme_onset', a, ph, b-a)
        if a - sentence <= 1600 and not any(lo < a/RATE-0.01 and hi > a/RATE-0.3 for lo, hi in own):
            add('sentence_start', a, ph, b-a)
        if ph in VOWELS and b-a >= 3200:
            add('sustained_vowel', a + 1920, ph, b-a-1920)
        if any(lo <= a/RATE < hi for lo, hi in others):
            add('interruption_overlap', a, ph, b-a)
        if not any(lo < b/RATE+0.3 and hi > b/RATE+0.01 for lo, hi in own):
            add('silence_abandon', b+320, 'SIL', 4480)
    rng = np.random.default_rng(20261229)
    for kind, items in sorted(groups.items()):
        cap = limit if kind == 'new_phoneme_onset' else max(1, limit//4)
        for n in sorted(rng.choice(len(items), min(cap, len(items)), replace=False)):
            a, ph, duration = items[n]
            for ms in (100, 250):
                cutoff = (a - ms * 16) // HOP * HOP
                yield dict(key=key, kind=kind, phone=ph, at=a, duration=duration, ms=ms, cutoff=cutoff)


def recognize(job):
    from pocketsphinx import Decoder
    key, examples, dest = job
    d = Decoder(loglevel='FATAL', bestpath=False, fwdflat=False, maxhmmpf=1200)
    audio = np.memmap(ROOT / 'segments' / (key + '.s16'), dtype='<i2', mode='r')
    # Re-decode from a fixed two-second lookback. No state from any newer cutoff.
    for e in sorted(examples, key=lambda e: e['cutoff']):
        stop = e['cutoff']
        d.start_utt()
        pcm = audio[stop-2*RATE:stop]
        for i in range(0, len(pcm), 1600):
            d.process_raw(pcm[i:i+1600].tobytes(), False, False)
        hyp = d.hyp()
        words = hyp.hypstr.split() if hyp else []
        pron = d.lookup_word(words[-1]) if words else None
        e['asr'] = pron.split()[-1] if pron else 'SIL'
        d.end_utt()
    (dest / (key + '.json')).write_text(json.dumps(examples))
    return key, len(examples)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('--limit', type=int, default=32)
    parser.add_argument('--workers', type=int, default=3)
    args = parser.parse_args()
    out = args.root / 'events'
    out.mkdir(exist_ok=True)
    index = json.loads((ROOT / 'segments.json').read_text())
    tasks = []
    for path in sorted((args.root / 'labels/dev').glob('*.json')):
        tasks.append((path.stem, list(events(path, index, args.limit)), out))
    if len(tasks) != 16:
        raise ValueError('Expected 16 dev tracks')
    with Pool(args.workers) as pool:
        for result in pool.imap_unordered(recognize, tasks):
            print(*result, flush=True)
