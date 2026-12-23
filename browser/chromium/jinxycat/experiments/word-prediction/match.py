"""EXPERIMENT, not used by any product. Predicts the word a person will be saying 100 ms from now, when they
are expected to say one of a few known phrases. It matches sound directly; there is no speech recogniser.
Usage: python3 match.py SPEECH_FOLDER     (made by make_speech.py; needs numpy)"""
import collections, functools, json, pathlib, re, sys
import numpy as np

C = json.loads((pathlib.Path(__file__).parent / 'set.json').read_text())
HOP, WIN, FFT, BANDS = 160, 400, 512, 26  # 16 kHz: a 25 ms window every 10 ms
mel, hz = lambda f: 2595 * np.log10(1 + f / 700), lambda m: 700 * (10 ** (m / 2595) - 1)
edge = hz(np.linspace(mel(80), mel(7600), BANDS + 2)) * FFT / 16000; k = np.arange(FFT // 2 + 1)
FILTERS = np.maximum(0, np.minimum((k - edge[:-2, None]) / (edge[1:-1] - edge[:-2])[:, None], (edge[2:, None] - k) / (edge[2:] - edge[1:-1])[:, None]))
DCT = np.cos(np.pi * np.arange(13)[:, None] * (np.arange(BANDS) + .5) / BANDS) * np.sqrt(2 / BANDS); WINDOW = np.hamming(WIN)

def cepstra(pcm):
    """13 numbers per frame. A frame uses sound only up to its own end."""
    x = np.r_[np.zeros(WIN - HOP, 'f4'), pcm.astype('f4') / 32768]; x = x - .97 * np.r_[0, x[:-1]]; n = (len(x) - WIN) // HOP + 1
    frames = np.lib.stride_tricks.sliding_window_view(x, WIN)[::HOP][:n] * WINDOW
    L = np.log((np.abs(np.fft.rfft(frames, FFT)) ** 2) @ FILTERS.T + 1e-6); c = L @ DCT.T; top, t = np.empty(n), -6.
    for i, v in enumerate(L.mean(1)): t = max(v, t - .01); top[i] = t
    c[:, 0] = np.maximum(L.mean(1) - top, -7); return c  # loudness, against the loudest just heard

def stack(c, average, weight=60.):
    """Takes out the voice and microphone's own colour with a running average, then adds 3 earlier frames."""
    c = c.copy(); m, w = average * weight, weight
    for i in range(len(c)):
        if c[i, 0] > -3: m = m * .995 + c[i, 1:]; w = w * .995 + 1
        c[i, 1:] -= m / w
    return np.concatenate([c] + [np.r_[np.repeat(c[:1], d, 0), c[:-d]] for d in (3, 6, 10)], 1)

@functools.lru_cache(None)
def clip(name):
    base = FOLDER / name; c = cepstra(np.fromfile(f'{base}.s16', '<i2'))
    marks = [x for x in json.loads(pathlib.Path(f'{base}.json').read_text()) if x['kind'] == 'word' and re.search(r'\w', x['text'])]
    at = [x['at'] for x in marks] + [(np.flatnonzero(c[:, 0] > -4.5)[-1] + 1) * .01]
    return c, [(a, max(b, a + .02), re.sub(r"[^\w']", '', x['text']).lower()) for a, b, x in zip(at, at[1:], marks)]

def pieces(words, per): return [(a + (b - a) * s / per[w], a + (b - a) * (s + 1) / per[w]) for w, (a, b, _) in enumerate(words) for s in range(per[w])]

def groups(X, n):
    r = np.random.RandomState(0); c = X[r.choice(len(X), n, False)]
    for _ in range(20): a = ((X[:, None] - c[None]) ** 2).sum(2).argmin(1); c = np.stack([X[a == j].mean(0) if (a == j).any() else c[j] for j in range(n)])
    return c

def build():
    """Cuts every word into about 50 ms pieces and learns the average sound of each, over the build voices."""
    texts = [f'T{i}' for i in range(len(C['talk']))] + [f'P{i}' for i in range(len(C['phrases']))]
    loud = np.concatenate([clip(f'{t}.{v}')[0] for t in texts for v in C['build']]); average = loud[loud[:, 0] > -3, 1:].mean(0); X, Y, info = [], [], []
    for t in texts:
        R = [(stack(clip(f'{t}.{v}')[0], average), clip(f'{t}.{v}')[1]) for v in C['build']]; n = collections.Counter(len(r[1]) for r in R).most_common(1)[0][0]; R = [r for r in R if len(r[1]) == n]
        per = [max(2, round(np.median([r[1][w][1] - r[1][w][0] for r in R]) / .05)) for w in range(n)]
        for q, w in enumerate(w for w in range(n) for _ in range(per[w])):
            got, length = [], []
            for f, words in R: a, b = pieces(words, per)[q]; a = int(round(a * 100)); b = max(a + 1, int(round(b * 100))); got.append(f[a:b]); length.append(b - a)
            got = np.concatenate([g for g in got if len(g)]); X.append(got); Y.append(np.full(len(got), len(info))); info.append((t, w, R[0][1][w][2], float(np.mean(length))))
    X, Y = np.concatenate(X), np.concatenate(Y); n = len(info); mu = np.stack([np.bincount(Y, X[:, d], n) for d in range(X.shape[1])], 1) / np.bincount(Y, minlength=n)[:, None]
    l, U = np.linalg.eigh(np.cov((X - mu[Y]).T) + 1e-3 * np.eye(X.shape[1])); T = U / np.sqrt(l); T = (T @ np.linalg.eigh(T.T @ np.cov(mu.T) @ T)[1][:, ::-1])[:, :28]
    quiet = np.concatenate([stack(clip(f'{t}.{v}')[0], average)[clip(f'{t}.{v}')[0][:, 0] < -5] for t in texts[:40] for v in C['build']]) @ T
    return dict(average=average, T=T, mu=mu @ T, info=info, quiet=groups(quiet, 8))

class Matcher:
    """The known phrases compete with single everyday words, so ordinary talk has its own explanation: ''."""
    def __init__(s, B, phrases, scale=.06, known=.15, rest=.2, ahead=10):
        I = B['info']; s.B, s.scale = B, scale; ids = [i for i, x in enumerate(I) if x[0] in phrases or x[0][0] == 'T']; n = len(ids); s.mu = B['mu'][ids]
        ours = np.array([I[i][0] in phrases for i in ids]); unit = [(I[i][0], 0 if o else I[i][1] + 1) for i, o in zip(ids, ours)]; first = np.array([i == 0 or unit[i] != unit[i - 1] for i in range(n)])
        begin = np.zeros(n + 1); begin[0] = rest; begin[1:][first & ours] = known / (first & ours).sum(); begin[1:][first & ~ours] = (1 - rest - known) / (first & ~ours).sum()
        A = np.zeros((n + 1, n + 1)); A[0] = begin * .1; A[0, 0] += .9
        for i in range(n):
            go = min(.9, 1 / max(I[ids[i]][3], 1.1)); A[i + 1, i + 1] += 1 - go
            if i == n - 1 or first[i + 1]: A[i + 1] += go * begin
            else: A[i + 1, i + 2] += go * .9; A[i + 1, i + 3 if i + 2 < n and not first[i + 2] else i + 2] += go * .1
        names = [''] + [I[i][2] if o else '' for i, o in zip(ids, ours)]; s.words = sorted(set(names)); later = np.linalg.matrix_power(A, ahead); s.A = A
        s.later = np.stack([later[:, [m == w for m in names]].sum(1) for w in s.words], 1); s.p = np.eye(n + 1)[0]
    def run(s, c):
        """For each 10 ms frame, how likely each word is `ahead` frames later. Uses no later sound."""
        X = stack(c, s.B['average']) @ s.B['T']; far = lambda M: ((X[:, None] - M[None]) ** 2).sum(2); fit = -.5 * np.c_[far(s.B['quiet']).min(1), far(s.mu)] * s.scale; out = []; s.p = np.eye(len(s.A))[0]
        for f in fit: p = (s.p @ s.A) * np.exp(f - f.max()); s.p = p / p.sum(); out.append(s.p @ s.later)
        return np.array(out)

def score(B, sets, carrier):
    skip = len(C['carriers'][carrier].split()); G = []; new = []
    for ids in sets:
        M = Matcher(B, {f'P{i}' for i in ids})
        for i in ids:
            for v in C['check']:
                c, words = clip(f'P{i}.{v}.{carrier}'); q = M.run(c); at = lambda t: next((j for j, (a, b, _) in enumerate(words) if a <= t < b), None)
                for t in range(0, len(q), 2):
                    now = (t + 1) * .01; j = at(now + .1)
                    if j is None: continue
                    if j < skip: G.append((q[t][1:].max(), 0, 0)); continue  # any guess during the lead-in words is wrong
                    right = M.words[1 + int(q[t][1:].argmax())] == words[j][2]; G.append((q[t][1:].max(), right, 1))
                    if at(now) != j: new.append(right)
    G = np.array(sorted(G, reverse=True)); ok = np.flatnonzero(np.cumsum(G[:, 1]) / np.arange(1, len(G) + 1) >= .8); n = G[:, 2].sum()
    return G[:, 1].sum() / n, np.mean(new), G[:ok[-1] + 1, 2].sum() / n if len(ok) else 0, int(n)

if __name__ == '__main__':
    FOLDER = pathlib.Path(sys.argv[1]); B = build(); r = np.random.RandomState(0); sets = [list(r.choice(len(C['phrases']), 4, False)) for _ in range(2)]
    for i, c in enumerate(C['carriers']): a = score(B, sets, i); print(f'{c + "<title>":28s} every moment {a[0]:.0%}   new words {a[1]:.0%}   guesses while 80% right {a[2]:.0%}   ({a[3]} moments)', flush=True)
