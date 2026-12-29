"""Causality checks independent of corpus and private checkpoints."""
import io
import unittest

import numpy as np
import torch

from acoustics import causal, HOP
from stream import Predictor, Slow, Cache, run


class TestStreaming(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        torch.set_num_threads(1)
        torch.manual_seed(13)
        cls.model = Slow(width=48, depth=1).eval()
        cls.pcm = np.random.default_rng(17).integers(-4000, 4000, 410*HOP, dtype='i2')

    def test_prefix_canary(self):
        p = 245 * HOP
        a = self.pcm.copy()
        b = self.pcm.copy()
        b[p] = 10000
        b[p+1:] = -a[p+1:]
        feat = causal(a)
        np.testing.assert_array_equal(feat[:245], causal(a[:p]))
        np.testing.assert_array_equal(feat[:245], causal(b)[:245])
        with torch.no_grad():
            whole = torch.from_numpy(feat[:400].copy())[None]
            other = whole.clone()
            other[:, 245:] = 1e4
            left = self.model(whole)[:, :245]
            right = self.model(other)[:, :245]
            self.assertTrue(torch.equal(left,right))
        data = []
        for pcm in (a, b, a[:p]):
            out = io.BytesIO()
            report = run(self.model,100,io.BytesIO(pcm.tobytes()),out)
            self.assertEqual(report['firstTargetSample'],1920)
            self.assertEqual(report['emittedSamples'],len(pcm)-240)
            data.append(out.getvalue())
        self.assertTrue(data[0].startswith(data[-1]) and data[1].startswith(data[-1]))
        self.assertNotEqual(data[0],data[1])

    @torch.inference_mode()
    def test_cached_history_matches_batch(self):
        features = causal(self.pcm)[:400]
        model = self.model
        cache = Cache(model)
        for row in features:
            forecast = cache.update(row)
        expected = model(torch.from_numpy(features)[None])[0,-1]
        torch.testing.assert_close(forecast, expected, atol=3e-6, rtol=1e-5)
        with self.assertRaises(RuntimeError):
            cache.update(row)

    def test_wrap(self):
        state = Predictor(self.model,250)
        for block in self.pcm.reshape(-1,80):
            state.step(block)
        self.assertEqual([c.length for c in state.caches],[210,10])
        actual = state.frames[np.arange(10,410)%400]
        np.testing.assert_array_equal(actual, causal(self.pcm)[-400:].astype('f2').astype('f'))


if __name__ == '__main__':
    unittest.main()
