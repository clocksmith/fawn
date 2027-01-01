# Waveform Lab

The sample predictor reduced mean squared error by 25% at 10 ms on development speech, with no advantage over silence at 100, 250 or 500 ms.

The [spontaneous speech benchmark](MOONSHOT.doc.jsonl) measures median error reduction on unseen sentences, tests alternative predictors and checks when each forecast arrives over digital audio pipes.

Open **Fawn → Open Jinxycat Studio → Waveform Lab**. Tap **Record** and speak for up to 30 seconds, then tap **Stop** to see **What you said** above **What it predicted** on one shared timeline. Replay uses a single play button and a switch between the two tracks at the exact same moment, with no added delay or shift. **What it predicted** draws and plays the full raw 16 kHz forecast—including wrong parts—with only the initial warmup shaded as no prediction yet; the lead selector, error score, save buttons, and the muted version (**As Jinxycat would play it, muted when you pause**) live under **Details**.
A 48 kHz context feeds a continuous 3:1 filter. The score always uses the raw 16 kHz forecast.
The optional stereo chirp importer measures only the recorded path. The browser latency estimate
does not establish the time from microphone to headphone. The lab has no connection to the call mix. Nothing is saved unless you tap a Save button, and closing the tab discards the take.
The Chrome build includes the sample predictor only. The spectral experiment stays offline.

## Longer context

The [new-onset screen](SCREEN.doc.jsonl) failed the [development gate](PLAN.doc.jsonl). The eight-second
candidate identified 44 of 512 new sounds at 100 ms. The training-frequency control got 45.
Do not use the candidate for transmission. See [reproduction steps](SCREEN.doc.jsonl#reproduce-the-screen)
for the offline training, PCM pipes and independent scoring workflow.

## What is predicted

The input is mono PCM at 16 kHz. Every 5 ms, the sample predictor uses the latest 64 ms to predict the
80 samples starting at the next unseen sample plus the chosen lead. The AudioWorklet stores predictions
at those future indices before the target enters the predictor. Scoring drops warmup and unobserved
targets; replay aligns the full recording on one clock with warmup shaded as no prediction yet and playing silence.
A browser audio quantum can contain more than one input block. Lead measures signal time only.
The Waveform Lab page offers leads of 5 to 500 ms in Details and opens at 10 ms.
Hardware buffers, resampling, callback scheduling, compute and playback all take time.
These results do not demonstrate an audible lead in a call.

For each forecast, normalized autocorrelation estimates the most recent pitch period and its change.
Twelve input values per future sample include aligned samples from two earlier periods, a local
average, a version following a pitch glide, periodicity and energy trend interactions. A separate
ridge regression for each horizon maps these values directly to the future sample. The model
minimizes squared error and becomes quiet when phase is uncertain. It has no text or future phonemes.

## Playing and stopping

`ForecastQueue` plays each sample at the moment it describes, so by default nothing is heard early. With
`playAhead` set, up to `delay`, `queue.played` holds the sound that many milliseconds sooner. The lab page does
not use it. A stop fades the output over 10 ms and drops everything queued. Sound already sent to the speaker
cannot be recalled: after a sudden stop, about `playAhead` + 15 ms of false sound is heard.

`StopGate` compares the input with the forecast and mutes when the input falls 10 dB below it at every nearby
moment. This finds a stop in a noisy room and ignores the short closures inside words. When the forecast is much
quieter than the speech, it falls back to a fixed near-silence threshold.

These are cuts in AMI speech with steady room-like noise added, 12 speakers whose clips were not used to tune
the gate. Each entry is the share of cuts silent within 30 ms, before audio hardware, for the previous gate,
which used a fixed threshold, and then for this one.

| Forecast | Noise at -57 dBFS | Noise at -50 dBFS |
| --- | ---: | ---: |
| This predictor, 10 ms ahead | 98% → 99% | 89% → 94% |
| Recorded speech standing in for a perfect forecast, 100 ms ahead | 71% → 94% | 0% → 81% |

Known limits:

- **Quiet forecast:** the gain is gone once the forecast is 14 dB too quiet. This predictor is that quiet at 40 ms
  and above, and there the gate almost never stops in time in the -50 dBFS room.
- **Loud forecast:** 100 ms ahead, 97% of a forecast 20 dB too loud is muted, against 8% with the previous gate.
- **Late forecast:** 10 ms ahead, a forecast 20 ms late has 5% of its speech muted, 25 ms late 13%, 30 ms late 22%
  and 40 ms late 30 to 32%. The previous gate muted 2 to 3%.
- **Wrong words:** 59 to 65% of the forecast is muted, against 10 to 22% with the previous gate.
- **Playing ahead:** at 100 and 250 ms, false sound follows 74 to 95% of real stops if the forecast carries on. No
  gate can prevent that. At 250 ms, stops are also slower for a very quiet forecast, one 16 dB too loud, or
  with another voice nearby.
- **Other voices:** the gate judges level, not who is speaking. A loud enough voice nearby keeps it open.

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

## Digital audio only

`digital.mjs` reads mono 16 kHz signed 16-bit little-endian PCM from stdin and
writes the same format to stdout. Choose a lead of 5, 10, 20, 40, 80, 100, 250 or 500 ms.
For a WAV file, for example, run

```sh
ffmpeg -v error -i input.wav -ar 16000 -ac 1 -f s16le - |
  node digital.mjs 100 2>score.json |
  ffmpeg -v error -f s16le -ar 16000 -ac 1 -i - forecast.wav
```

The first output block is available after 13 input blocks (65 ms) and predicts
the samples starting at 65 ms plus the lead. To compare, align sample zero of the output
with `firstTargetSample` in the input. The JSON score compares emitted PCM with the
later target as it arrives, ignoring the final incomplete input block and predictions
whose targets have yet to arrive. An all-zero target has no relative error score.

## Measuring coverage

`node score-samples.mjs samples.json --steady` counts cutoffs with a product of consecutive
pitch correlations of at least 0.85, relative period change at most 0.005 and absolute
energy slope at most 0.2. This exploratory selection uses only the prefix. It kept
7,355 of 119,291 development cutoffs (6.17%). At 100 ms their pooled sample error
decreased by just 0.057% versus silence. Even this subset gave no useful long lead.

## Distribution of waveform error reduction

At 100 ms lead, none of the 23,729 scored windows beat silence by more than 25%.

`node distribution.mjs` uses identical non-overlapping 100 ms target windows at all leads,
within the development segments. Each window contains 20 successive 5 ms predictions.
The predictor receives only the preceding samples available at its cutoff. For scoring,
5,549 windows below −60 dBFS RMS were excluded to avoid dividing by near-zero energy.
For each retained window the reduction is 100 × (1 − squared error / target energy).
A negative value means silence had less error. Each window counts equally here. The
previous pooled score weights high-energy samples more heavily and uses different cutoffs.

| Lead | 10th percentile | Median | 90th percentile | 99th percentile | Windows above 25% reduction |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 5 ms | −9.94% | 33.35% | 88.54% | 97.05% | 54.54% |
| 10 ms | −11.83% | 14.43% | 76.86% | 92.88% | 43.30% |
| 20 ms | −11.94% | 1.64% | 51.25% | 77.20% | 25.68% |
| 40 ms | −6.03% | −0.03% | 14.94% | 38.41% | 4.23% |
| 80 ms | −0.70% | −0.01% | 0.74% | 3.37% | 0% |
| 100 ms | −0.52% | −0.01% | 0.43% | 1.86% | 0% |
| 250 ms | −0.35% | −0.01% | 0.19% | 0.99% | 0% |
| 500 ms | −0.64% | −0.005% | 0.26% | 1.39% | 0% |

A proposed first engineering target at 100 ms is a nonnegative 10th percentile,
at least 25% median reduction, and at least 75% at the 90th percentile. This aims
for typical performance between today's 5 and 10 ms results with fewer bad misses.
These numbers are a design choice. Demonstrating an audible lead requires a separate
timed comparison of matching sounds, accounting for processing time and false starts.
