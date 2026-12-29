"""Training labels and development scoring only. No text or aligner state enters a candidate."""
import argparse
import json
import math
from multiprocessing import Pool
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
from pocketsphinx import Decoder
from unseen import ROOT, build, sentences

decoder = None


def align(job):
    global decoder
    part, key, member, ranges, dest = job
    path = dest / part / (key + '.json')
    path.parent.mkdir(parents=True, exist_ok=True)
    if decoder is None:
        decoder = Decoder(lm=None, loglevel='FATAL')
    audio = np.memmap(ROOT / 'segments' / (key + '.s16'), dtype='<i2', mode='r')
    with zipfile.ZipFile(ROOT / 'notes/manual.zip') as archive:
        doc = ET.fromstring(archive.read(member))
    labels = []
    skipped = 0
    kept = 0
    for words in sentences(doc):
        start = math.ceil(words[0][1] * 16000)
        end = math.floor(words[-1][2] * 16000)
        if part == 'dev' and (start, end) not in ranges:
            continue
        if (end - start < 1600 or start < 0 or end > len(audio)
                or not all(decoder.lookup_word(w[0]) for w in words)):
            skipped += 1
            continue
        pcm = audio[start:end].tobytes()
        try:
            decoder.set_align_text(' '.join(w[0] for w in words))
            for phase in range(2):
                if phase:
                    decoder.set_alignment()
                decoder.start_utt()
                decoder.process_raw(pcm, False, True)
                decoder.end_utt()
            aligned = decoder.get_alignment()
            if aligned is None:
                raise RuntimeError('no alignment')
            phones = []
            for phone in aligned.phones():
                a = start + 160 * phone.start
                b = min(end, a + 160 * phone.duration)
                if b > a and phone.name not in ('SIL', '+NSN+', '+SPN+'):
                    phones.append([a, b, phone.name, start])
            if not phones:
                raise RuntimeError('empty alignment')
            labels.extend(phones)
            kept += 1
        except RuntimeError:
            decoder = Decoder(lm=None, loglevel='FATAL')
            skipped += 1
    path.write_text(json.dumps(dict(phones=labels, kept=kept, skipped=skipped)))
    return key, kept, skipped, len(labels)


def jobs(dest):
    split = json.loads((ROOT / 'split.json').read_text())
    mask = build()
    (dest / 'mask.json').write_text(json.dumps(mask))
    speakers = set()
    series = set()
    with zipfile.ZipFile(ROOT / 'notes/manual.zip') as z:
        meetings = ET.fromstring(z.read('corpusResources/meetings.xml'))
    batch = []
    for part in ('dev', 'train'):
        current = set()
        families = set()
        for m in meetings.iter('meeting'):
            name = m.get('observation')
            if name not in split[part]:
                continue
            families.add(name[:-1] if name[-1].isalpha() else name)
            for s in m.iter('speaker'):
                current.add(s.attrib['global_name'])
                key = name + '.Headset-' + s.attrib['channel']
                member = 'words/' + name + '.' + s.attrib['nxt_agent'] + '.words.xml'
                ranges = set(map(tuple, mask['ranges'].get(key, [])))
                batch.append((part, key, member, ranges, dest))
        if current & speakers or families & series or not current:
            raise ValueError('Invalid split')
        speakers.update(current)
        series.update(families)
    return batch


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('dest', type=Path)
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    args.dest.mkdir(parents=True, exist_ok=True)
    tasks = jobs(args.dest)
    with Pool(args.workers) as pool:
        for result in pool.imap_unordered(align, tasks):
            print(*result, flush=True)
