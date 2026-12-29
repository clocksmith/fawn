"""Small multi-horizon causal control. No corpus access at model import."""
import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from acoustics import HOP, PHONES, HORIZONS

CLASSES = len(PHONES)
CHANNELS = CLASSES + 84
CONTEXT = 400


class Block(nn.Module):
    def __init__(self, width):
        super().__init__()
        self.attn = nn.Sequential(nn.LayerNorm(width), nn.Linear(width, 3*width))
        self.mix = nn.Linear(width, width)
        self.ff = nn.Sequential(nn.LayerNorm(width), nn.Linear(width, 4*width),
                                nn.GELU(), nn.Dropout(0.1), nn.Linear(4*width, width))

    def forward(self, x):
        b, t, c = x.shape
        q, k, v = self.attn(x).reshape(b, t, 3, 6, c//6).permute(2, 0, 3, 1, 4).unbind(0)
        y = F.scaled_dot_product_attention(q, k, v, is_causal=True)
        x = x + self.mix(y.transpose(1, 2).reshape(b, t, c))
        return x + self.ff(x)


class Slow(nn.Module):
    def __init__(self, width=288, depth=4):
        super().__init__()
        self.input = nn.Conv1d(83, width, 3)
        self.blocks = nn.Sequential(*(Block(width) for _ in range(depth)))
        self.head = nn.Sequential(nn.LayerNorm(width), nn.Linear(width, len(HORIZONS)*CHANNELS))

    def forward(self, x):
        if x.size(1) > CONTEXT:
            raise ValueError('context overflow')
        x = self.input(F.pad(x.transpose(1, 2), (2, 0))).transpose(1, 2)
        return self.head(self.blocks(x)).unflatten(-1, (len(HORIZONS), CHANNELS))


def labels(path, n):
    # Index i is the target interval [i * HOP, (i + 1) * HOP).
    y = np.full(n, -100, dtype='i8')
    duration = np.zeros(n, dtype='f')
    starts = []
    for a, b, ph, _ in json.loads(path.read_text())['phones']:
        start, end = a//HOP, min(n, (b+HOP//2)//HOP)
        if start >= n:
            continue
        y[start:end] = PHONES.index(ph)
        duration[start:end] = np.log(max(1, (b-a)/HOP))
        starts.append((start, ph, b-a))
    for start, ph, length in starts:
        y[start] = PHONES.index(ph)
        duration[start] = np.log(max(1, length/HOP))
    return y, duration


def training_data(root, length):
    offsets, examples = [], []
    for path in sorted((root/'features/train').glob('*.npy')):
        x = np.load(path, mmap_mode='r')
        y, dur = labels(root/'labels/train'/path.with_suffix('.json').name, len(x))
        valid = np.flatnonzero(y > 0)
        for i in valid[::50]:
            offsets.append((len(examples), min(max(0, i-length//2), len(x)-length-20)))
        examples.append((x, y, dur))
    if len(examples) != 96 or not offsets:
        raise ValueError('Incomplete training tracks')
    return examples, offsets


def batch(data, starts, length, device):
    ids = np.arange(length)[:, None] + np.array(HORIZONS)[None, :] / 20
    future = ids.astype('i8') + 1
    rows = []
    for track, i in starts:
        x, y, dur = data[track]
        end = i + length + 18
        block = np.asarray(x[i:end], dtype='f')
        rows.append((block[:length], y[i+future], dur[i+future], block[future+1]))
    return [torch.from_numpy(np.stack(v)).to(device) for v in zip(*rows)]


def loss(out, ph, dur, spec):
    logit, sound, timing = out[..., :CLASSES], out[..., CLASSES:-1], out[..., -1]
    labelled = ph > 0
    count = labelled.float().sum().clamp(min=1)
    ce = F.cross_entropy(logit.flatten(0, 2), ph.flatten(), ignore_index=-100, reduction='sum')/count
    duration = ((timing-dur).abs()*labelled).sum()/count
    return ce + (sound-spec).abs().mean()*2 + duration*0.15 + (sound[..., 80:]-spec[..., 80:]).abs().mean()


def train(args):
    torch.manual_seed(817)
    torch.set_num_threads(3)
    rng = np.random.default_rng(817)
    data, starts = training_data(args.root, args.frames)
    model = Slow().to(args.device)
    opt = torch.optim.AdamW(model.parameters(), lr=0.00035)
    print('parameters',sum(p.numel() for p in model.parameters()),'chunks',len(starts),flush=True)
    now = time.monotonic()
    for step in range(1, args.steps+1):
        selected = [starts[i] for i in rng.integers(len(starts), size=args.batch)]
        x, ph, dur, spec = batch(data, selected, args.frames, args.device)
        opt.zero_grad(set_to_none=True)
        err = loss(model(x), ph, dur, spec)
        err.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0, error_if_nonfinite=True)
        opt.step()
        if step == 1 or step % 25 == 0 or step == args.steps:
            print(step, round(err.item(), 5), round(time.monotonic()-now, 2), flush=True)
        if step % 100 == 0 or step == args.steps:
            file = args.root/'slow.pt'
            torch.save({'step':step, 'state':model.state_dict()}, file.with_suffix('.partial'))
            file.with_suffix('.partial').replace(file)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('root', type=Path)
    p.add_argument('--device', choices=['cpu','mps','cuda'], default='cpu')
    p.add_argument('--steps', type=int, default=600)
    p.add_argument('--frames', type=int, default=400)
    p.add_argument('--batch', type=int, default=6)
    train(p.parse_args())
