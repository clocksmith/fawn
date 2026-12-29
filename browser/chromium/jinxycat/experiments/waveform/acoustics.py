"""Causal 50 Hz log-mel, pitch and energy features. Fixed normalization, no utterance statistics."""
import argparse
from pathlib import Path
import json
import numpy as np
from scipy.fft import rfft, irfft

RATE = 16000
HOP = 320
WIDTH = 640
FFT = 1024
PHONES = ('SIL AA AE AH AO AW AY B CH D DH EH ER EY F G HH IH IY JH K L M N NG OW OY P R S SH T TH UH UW V W Y Z ZH').split()
HORIZONS = [40, 80, 100, 150, 200, 250, 300]
WINDOW = np.hanning(WIDTH).astype('f')
FREQ = np.fft.rfftfreq(FFT, 1 / RATE)
EDGES = 700 * (np.exp(np.linspace(0, np.log1p(8000 / 700), 82)) - 1)
BANK = np.stack([np.maximum(0, np.minimum((FREQ - a) / (b - a), (c - FREQ) / (c - b)))
                 for a, b, c in zip(EDGES, EDGES[1:], EDGES[2:])]).astype('f')
BANK /= BANK.sum(1, keepdims=True)


def features(frames):
    """Each row ends strictly before its prediction cutoff."""
    x = frames.astype('f') / 32768
    power = np.abs(rfft(x * WINDOW, n=FFT)) ** 2
    mel = np.log(1e-8 + power @ BANK.T)
    corr = irfft(power)[:, :241]
    lags = 40 + corr[:, 40:].argmax(1)
    quality = corr[np.arange(len(x)), lags] / np.maximum(corr[:, 0], 1e-8)
    energy = np.log(1e-6 + np.sqrt(np.mean(x[:, -HOP:] ** 2, axis=1)))
    return np.column_stack([(mel + 5) / 5, (energy + 5) / 3, quality,
                            np.log(100 / lags) * (quality > 0.35)]).astype('f')


def causal(audio):
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(audio, (WIDTH-HOP, 0)), WIDTH)[::HOP]
    return np.concatenate([features(frames[i:i+2048]) for i in range(0, len(frames), 2048)])


if __name__ == '__main__':
    from unseen import ROOT
    parser = argparse.ArgumentParser()
    parser.add_argument('dest', type=Path)
    args = parser.parse_args()
    split = json.loads((ROOT / 'split.json').read_text())
    for part in ('dev', 'train'):
        out = args.dest / part
        out.mkdir(exist_ok=True, parents=True)
        for meeting in split[part]:
            for i in range(4):
                key = f'{meeting}.Headset-{i}'
                samples = np.memmap(ROOT / 'segments' / (key + '.s16'), dtype='<i2', mode='r')
                array = causal(samples)
                if not np.isfinite(array).all():
                    raise ValueError('Nonfinite features')
                np.save(out / key, array.astype('f2'))
            print(part, meeting, flush=True)
