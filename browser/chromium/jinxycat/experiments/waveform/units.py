"""Exploratory CPU pivot. Predict phone identity conditional on a new onset in a 20 ms bin."""
import argparse
import json
from pathlib import Path

import numpy as np
from sklearn.cluster import MiniBatchKMeans
from sklearn.linear_model import LogisticRegression
from scipy.sparse import csr_matrix

from acoustics import HOP, PHONES

LAGS = np.array([1,2,3,4,5,7,9,12,17,25,33,50,75,100,200,300,400])
SIZE = 128


def tokens(mel, ends, centers):
    # Tokenize trailing acoustics only. Missing lookback has a separate code.
    pos = ends[:, None] - LAGS
    valid = pos >= 0
    unique, inverse = np.unique(pos[valid], return_inverse=True)
    vectors = mel[unique].astype('f')
    indices = np.full(pos.shape, SIZE)
    distance = (centers**2).sum(1)[None] - 2*vectors @ centers.T
    indices[valid] = np.argmin(distance, axis=1)[inverse]
    indices += np.arange(len(LAGS)) * (SIZE+1)
    return csr_matrix((np.ones(indices.size), indices.ravel(), np.arange(len(ends)+1)*len(LAGS)),
                      shape=(len(ends),len(LAGS)*(SIZE+1)))


def train(root):
    from scipy.sparse import vstack
    paths = sorted((root/'features/train').glob('*.npy'))
    if len(paths) != 96:
        raise ValueError('Expected full training partition')
    bank = np.concatenate([np.load(path, mmap_mode='r')[::40] for path in paths]).astype('f')
    centers = MiniBatchKMeans(n_clusters=SIZE, n_init=1, random_state=817, batch_size=2048).fit(bank).cluster_centers_
    for ms in (100,250):
        inputs, labels = [], []
        for path in paths:
            mel = np.load(path, mmap_mode='r')
            rows = sorted(json.loads((root/'labels/train'/path.with_suffix('.json').name).read_text())['phones'])
            ends = []
            for prev, (a, _, phone, sentence) in zip(rows, rows[1:]):
                if prev[3] == sentence and prev[2] != phone and 0 <= a-prev[1] <= 160 and a >= 48000:
                    ends.append((a-16*ms)//HOP)
                    labels.append(PHONES.index(phone))
            inputs.append(tokens(mel, np.array(ends,dtype=int), centers))
        fit = LogisticRegression(C=0.02, max_iter=150, tol=1e-6).fit(vstack(inputs), labels)
        np.savez(root/f'units-{ms}.npz', centers=centers, classes=fit.classes_, w=fit.coef_, b=fit.intercept_)
        print(ms, len(labels), 'onsets', fit.n_iter_, flush=True)


def evaluate(root, ms):
    with np.load(root/f'units-{ms}.npz') as model:
        stats = []
        for path in sorted((root/'events').glob('*.json')):
            mel = np.load(root/'features/dev'/path.with_suffix('.npy').name, mmap_mode='r')
            events = [e for e in json.loads(path.read_text()) if e['ms']==ms and e['kind']=='new_phoneme_onset']
            ends = np.array([e['cutoff']//HOP for e in events])
            x = tokens(mel, ends, model['centers'])
            ll = x @ model['w'].T + model['b']
            prob = np.full((len(events), len(PHONES)), 1e-10)
            prob[:,model['classes']] = np.exp(ll-ll.max(1,keepdims=True))
            prob /= prob.sum(1,keepdims=True)
            for row, e in zip(prob, events):
                y = PHONES.index(e['phone'])
                stats.append((int(row.argmax()==y), -float(np.log(row[y]))))
        return dict(n=len(stats), hits=sum(x for x,_ in stats), nll=float(np.mean([y for _,y in stats])))


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('root', type=Path)
    root = p.parse_args().root
    train(root)
    report = {ms:evaluate(root, ms) for ms in (100,250)}
    (root/'units.json').write_text(json.dumps(report))
    print(report)
