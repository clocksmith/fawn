# Waveform Lab

The sample predictor reduced mean squared error by 25% at 10 ms on development speech, with no advantage over silence at 100, 250 or 500 ms.

Open **Fawn → Open Jinxycat Studio → Waveform Lab**. Choose a lead and record up to eight seconds.
The tab compares two tracks on the same clock and at the same gain. It does no pitch shifting for
a companion voice. The lab has no connection to the call mix. Closing the tab discards the take.
The Chrome build includes the sample predictor only. The spectral experiment stays offline.

## What is predicted

The input is mono PCM at 16 kHz. Every 5 ms, the sample predictor uses the latest 64 ms to predict the
80 samples starting at the next unseen sample plus the chosen lead. The AudioWorklet stores predictions
at those future indices before the target enters the predictor. It drops warmup and unobserved targets.
A browser audio quantum can contain more than one input block. Lead measures signal time only.
Hardware buffers, resampling, callback scheduling, compute and playback all take time.
These results do not demonstrate an audible lead in a call.

For each forecast, normalized autocorrelation estimates the most recent pitch period and its change.
Twelve input values per future sample include aligned samples from two earlier periods, a local
average, a version following a pitch glide, periodicity and energy trend interactions. A separate
ridge regression for each horizon maps these values directly to the future sample. The model
minimizes squared error and becomes quiet when phase is uncertain. It has no text or future phonemes.

## Development measurements

Training used 147,757 windows from 96 speakers. Evaluation used 119,291 cutoffs from 16 other
speakers. Every target and prefix came from a single annotated segment of at least 650 ms.
All leads share the same cutoffs, spaced 25 ms apart in each segment. The error columns are summed
squared sample error divided by summed target energy. Silence is 1. Lower is better. Repeat copies
the previous 5 ms. Loop extends the last pitch period. Correlation is the uncentered cosine of
predicted and observed samples. The last column counts speakers with lower error than silence.

| Lead (ms) | Model | Repeat | Loop | Correlation | Speakers |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 0.56443 | 2.09282 | 0.82380 | 0.66157 | 15/16 |
| 10 | 0.75212 | 1.98371 | 1.20078 | 0.50371 | 15/16 |
| 20 | 0.92151 | 1.99235 | 1.62367 | 0.28891 | 15/16 |
| 40 | 0.98871 | 2.02646 | 1.87289 | 0.10941 | 14/16 |
| 80 | 0.99989 | 2.03186 | 2.00405 | 0.01134 | 10/16 |
| 100 | 1.00022 | 2.04481 | 2.03772 | −0.00160 | 7/16 |
| 250 | 1.00007 | 2.09488 | 2.07801 | 0.00035 | 5/16 |
| 500 | 1.00011 | 2.18301 | 2.16362 | 0.00158 | 1/16 |

These are development results on meeting audio, with pauses and headset noise. They measure
the waveform including any background signal. They do not establish intelligibility or word accuracy.
No sealed recordings were used.

### Spectral experiment

An earlier model predicted 16 log spectral band energies from four frames within 96 ms,
advanced spectral peak phases, and reconstructed PCM by inverse FFT and overlap-add.
It used 144,519 training windows and 12,062 development cutoffs, scored on successive
pairs of 16 ms output blocks. Its baseline repeats the preceding 32 ms. The band errors
decreased while the phase-sensitive error remained worse than silence.

| Lead (ms) | Relative sample error | Band error (dB) | Repeat band error (dB) |
| ---: | ---: | ---: | ---: |
| 100 | 1.06717 | 10.61 | 11.79 |
| 250 | 1.03537 | 11.72 | 13.61 |
| 500 | 1.01775 | 12.39 | 14.76 |

## Reproduce

The fitted coefficients in `samples.json` derive from the [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/corpus/)
individual headset recordings, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The source recordings remain local. Set `AMI` to the prepared corpus directory containing
`split.json` (train and dev meeting IDs), `segments.json` (speaker and start/end seconds by headset),
and `segments/<meeting>.Headset-<channel>.s16` (little-endian PCM on the original meeting timeline).
Run from this directory with Node 22.

```sh
node fit-samples.mjs /tmp/samples.json
cmp /tmp/samples.json samples.json
node score-samples.mjs samples.json
node fit.mjs /tmp/spectral.json
node score.mjs /tmp/spectral.json
node --test ../../../tests/jinxycat-waveform.test.mjs
```
