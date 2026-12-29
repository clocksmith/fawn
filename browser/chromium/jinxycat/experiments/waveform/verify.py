"""Independent standard-library check. No model, audio, label or transcript access required."""
import hashlib
import json
import math
from pathlib import Path
from statistics import mean, median
import sys


def anonymize(file):
    rows = json.loads(Path(file).read_text())
    names = sorted({r['key'].split('.')[0] for r in rows})
    return [[names.index(r['key'].split('.')[0]), r['scores']] for r in rows
            if r['kind']=='new_phoneme_onset' and r['ms']==100]


def verify(raw):
    data = json.loads(raw)
    if len(data) != 512 or sorted(m for m, _ in data) != sorted(list(range(4))*128):
        raise ValueError('Wrong meeting counts')
    groups = []
    for group in [None, 0, 1, 2, 3]:
        rows = [r for i, r in data if group is None or group == i]
        summary = {}
        for model in ['slow','prior','asr_lm','short','persist','burg32','burg128','burg256','silence']:
            items = [row[model] for row in rows]
            if not all(math.isfinite(v) and v>=0 for item in items for v in item.values()):
                raise ValueError('Invalid metric')
            if any(row[model]['energy'] != row['slow']['energy'] for row in rows):
                raise ValueError('Energy mismatch')
            active = [item for item in items if item['energy'] > 0.00064]
            if not active:
                raise ValueError('No active windows')
            result = dict(mr=mean(r['mr'] for r in active),
                          p50=median(100*(1-r['error']/r['energy']) for r in active))
            if model in ('slow','prior','asr_lm','short'):
                if any(r['correct'] not in (0,1) for r in items):
                    raise ValueError('Invalid accuracy')
                result.update(hits=sum(r['correct'] for r in items), nll=mean(r['nll'] for r in items))
            summary[model] = result
        slow = summary['slow']
        passed = slow['hits'] > max(summary[m]['hits'] for m in ('prior','asr_lm'))
        passed &= slow['nll'] < min(summary[m]['nll'] for m in ('prior','asr_lm'))
        passed &= slow['mr'] < min(summary[m]['mr'] for m in ('persist','burg32','burg128','burg256','asr_lm'))
        groups.append(dict(meeting=group,passed=passed,summary=summary))
    return dict(sha256=hashlib.sha256(raw).hexdigest(),scale=all(g['passed'] for g in groups),groups=groups)


if __name__ == '__main__':
    if len(sys.argv) == 2:
        print(json.dumps(anonymize(sys.argv[1]),separators=(',',':'),allow_nan=False))
    else:
        print(json.dumps(verify(sys.stdin.buffer.read()),sort_keys=True))
