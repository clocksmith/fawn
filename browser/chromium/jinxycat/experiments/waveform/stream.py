"""Digital lab only. Read 16 kHz mono s16le. Emit raw forecasts, never retime or trim guesses."""
import argparse
import json
from pathlib import Path
import sys
import time
import numpy as np
import torch

from acoustics import HOP, HORIZONS, WIDTH, features
from render import synthesize
from slow import Slow, CONTEXT, CLASSES

BLOCK = 80


class Cache:
    # A complete window expires every 8 seconds. Start its successor at 4 s, so
    # stale higher-layer keys never leak more than a window of history.
    def __init__(self, model):
        self.model = model
        self.length = 0
        self.tail = torch.zeros((1, 83, 3))
        self.kv = [torch.empty(2, 1, 6, CONTEXT, block.mix.in_features//6)
                   for block in model.blocks]

    def update(self, row):
        if self.length >= CONTEXT:
            raise RuntimeError("Expired cache")
        self.tail[:, :, :2] = self.tail[:, :, 1:].clone()
        self.tail[0, :, 2] = torch.from_numpy(row)
        x = self.model.input(self.tail).transpose(1, 2)
        for block, kv in zip(self.model.blocks, self.kv):
            q, k, v = block.attn(x).reshape(1,1,3,6,-1).permute(2,0,3,1,4).unbind(0)
            kv[0,:,:,self.length:self.length+1] = k
            kv[1,:,:,self.length:self.length+1] = v
            # All available keys are past or present. An upper-left causal mask
            # on a single query would incorrectly attend only to the first key.
            y = torch.nn.functional.scaled_dot_product_attention(
                q, kv[0,:,:,:self.length+1], kv[1,:,:,:self.length+1])
            x = x + block.mix(y.transpose(1,2).reshape(1,1,-1))
            x = x + block.ff(x)
        self.length += 1
        return self.model.head(x).reshape(len(HORIZONS),-1)


class Predictor:
    def __init__(self, model, ms):
        self.model = model
        self.ms = ms
        self.head = HORIZONS.index(ms)
        self.audio = np.zeros(1024, dtype='i2')
        self.frames = np.zeros((CONTEXT, 83), dtype='f')
        self.count = 0
        self.caches = []
        self.phase = None
        self.predicted = None
        self.ticks = 0

    @torch.inference_mode()
    def step(self, frame):
        if frame.dtype != np.dtype('<i2') or frame.shape != (BLOCK,):
            raise ValueError('Expected 80 signed PCM16 samples')
        self.audio[:-BLOCK] = self.audio[BLOCK:]
        self.audio[-BLOCK:] = frame
        self.ticks += 1
        pos = self.ticks % 4 * BLOCK
        if pos == 0:
            row = self.frames[self.count % CONTEXT]
            row[:] = features(self.audio[-WIDTH:][None])[0].astype('f2')
            if self.count % (CONTEXT//2) == 0:
                self.caches = [c for c in self.caches if c.length < CONTEXT] + [Cache(self.model)]
            forecasts = [c.update(row) for c in self.caches]
            out = forecasts[0][self.head].numpy()
            self.count += 1
            controls = out[CLASSES:-1]
            wave, end = synthesize(self.audio.astype('f')/32768, controls, self.ms, self.phase)
            # Emit only the first 20 ms of a 40 ms forecast. Carry phase at the emitted boundary.
            hz = 160*np.exp(np.clip(controls[82], -0.88, 0.92))
            self.phase = (end-2*np.pi*hz*0.02) % (2*np.pi) if controls[81] > 0.2 else None
            self.predicted = wave[:HOP].copy()
        if self.predicted is None:
            return None
        return self.predicted[pos:pos+BLOCK].copy()


def load(path):
    model = Slow()
    state = torch.load(path, map_location='cpu', weights_only=True)
    model.load_state_dict(state['state'])
    return model.eval()


def run(model, ms, source, dest):
    stream = Predictor(model, ms)
    times = []
    emitted = 0
    while True:
        block = source.read(BLOCK*2)
        if not block:
            break
        if len(block) != BLOCK*2:
            raise ValueError('Partial input frame')
        start = time.perf_counter()
        pred = stream.step(np.frombuffer(block, dtype='<i2'))
        if stream.ticks % 4 == 0:
            times.append((time.perf_counter()-start)*1000)
        if pred is None:
            continue
        if not np.isfinite(pred).all() or np.max(np.abs(pred)) > 1:
            raise ValueError('Invalid forecast')
        dest.write(np.clip(np.rint(pred*32768), -32768, 32767).astype('<i2').tobytes())
        dest.flush()
        emitted += BLOCK
    return dict(firstTargetSample=HOP+ms*16, inputSamples=stream.ticks*BLOCK, emittedSamples=emitted,
                leadMs=ms, computeP95ms=float(np.percentile(times, 95)) if times else None)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('model', type=Path)
    parser.add_argument('ms', type=int, choices=HORIZONS)
    args = parser.parse_args()
    torch.set_num_threads(3)
    print(json.dumps(run(load(args.model), args.ms, sys.stdin.buffer, sys.stdout.buffer)), file=sys.stderr)
