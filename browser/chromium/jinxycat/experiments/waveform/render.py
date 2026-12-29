"""Shared causal harmonic/noise renderer. Only the caller knows the origin of controls."""
import numpy as np
from acoustics import EDGES, RATE, WIDTH


def synthesize(prefix, controls, ms, phase=None):
    """Render 40 ms at fixed lead, or continue from the last emitted phase."""
    if prefix.shape != (1024,) or controls.shape != (83,):
        raise ValueError('Invalid renderer input')
    t = np.arange(WIDTH) / RATE
    rms = np.exp(np.clip(controls[80]*3 - 5, -14, -1))
    voiced = np.clip((controls[81]-0.20)*2.5, 0, 1)
    f0 = 160*np.exp(np.clip(controls[82], -0.88, 0.92))
    if phase is None:
        past = np.arange(-len(prefix), 0)/RATE
        angle = np.angle(np.sum(prefix*np.exp(-2j*np.pi*f0*past)))
        phase = angle + 2*np.pi*f0*ms/1000
    # Interpolate the estimated spectral envelope onto harmonics and noise bins.
    envelope = np.exp(np.clip(controls[:80]*5 - 5, -18, 6)*0.5)
    freqs = f0*np.arange(1, int(7800/f0)+1)
    gains = np.interp(freqs, EDGES[1:-1], envelope)
    oscillators = np.cos(np.outer(2*np.pi*t + phase/f0, freqs))
    harmonic = oscillators @ gains
    bins = np.fft.rfftfreq(WIDTH, 1/RATE)
    noise = np.fft.irfft(np.interp(bins, EDGES[1:-1], envelope) *
                         np.exp(1j * np.arange(len(bins))**2 * 0.382))
    unit = lambda x: x / max(1e-10, np.sqrt(np.mean(x*x)))
    mixture = unit(harmonic)*np.sqrt(voiced) + unit(noise)*np.sqrt(1-voiced)
    return np.clip(unit(mixture)*rms, -1, 1).astype('f'), phase+2*np.pi*f0*WIDTH/RATE


def spectral(x, y):
    """Multi-resolution absolute magnitude error, normalized independently at each resolution."""
    values = []
    for n in (80, 160, 320, 640):
        def spectrum(z):
            frames = np.lib.stride_tricks.sliding_window_view(z, n)[::n//4]
            return np.abs(np.fft.rfft(frames*np.hanning(n)))
        truth = spectrum(y)
        values.append(np.sum(np.abs(spectrum(x)-truth))/max(float(truth.sum()), 1e-6))
    return float(np.mean(values))
