# The 100 ms onset test failed

On 512 held-out development onsets, the 4,319,716-parameter causal Transformer identified 44 new phones correctly. Always choosing the most frequent training phone got 45. All four meetings failed the joint [development gate](PLAN.md). **Stop scaling this model.** No sealed evaluation, live transmission or listening study is justified by these results.

## What was measured

The [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/corpus/) (CC BY 4.0) provided 24 training meetings with 96 speakers and four development meetings with 16 other speakers. There were no shared scenario series. Both partitions contain only design meetings. The training annotations total 6.30 hours, with 6.07 hours in segments at least 650 ms long. This is scenario-specific evidence.

PocketSphinx 5.1.1 aligned 5,491 of 7,610 training sentences and 429 of the 652 development sentences retained after text deduplication. The other sentences lacked usable duration, dictionary coverage or a successful alignment. The remaining data contained 108,846 training and 13,621 development phone labels. These are estimated boundaries from offline forced alignment. Alignment failures could bias the result. Each meeting contributed 128 primary events, sampled without model outputs.

For an onset at sample A, the last decision boundary is floor((A − H) / 320) × 320, with H in samples at 16 kHz. The new sound begins in the next 20 ms bin at that horizon. No predictor receives its exact start or identity. This is a conditional identification test. It does not establish that the system knows when a person will begin speaking. Each synthesized clip spans 40 ms from the requested horizon, with no timing search. A three-frame ablation uses the same checkpoint with only its most recent inputs.

| Method | Hits at 100 ms | NLL at 100 ms | Hits at 250 ms | NLL at 250 ms |
| --- | ---: | ---: | ---: | ---: |
| Training frequency | 45 | 3.3694 | 45 | 3.3694 |
| Streaming ASR and phone transitions | 34 | 3.4468 | 51 | 3.3772 |
| Three-frame ablation | 45 | 3.4469 | 45 | 3.4400 |
| Long context | 44 | 3.4498 | 44 | 3.4336 |
| Discrete acoustic units, exploratory | 45 | 3.3715 | 36 | 3.3769 |

NLL is mean negative log likelihood in nats. Lower is better. The ASR control feeds only the preceding two seconds to a streaming PocketSphinx word recognizer. The last hypothesized phone conditions a smoothed transition table estimated from training labels. This modest language control does not represent every possible streaming language model. The discrete follow-up clusters training features into 128 acoustic units and fits a regularized classifier over 17 lookback positions. It used 99,488 training onsets and did not improve on the prior at 100 ms.

| Event | Count per horizon | Top-1 at 100 ms | Top-1 at 250 ms | 100 ms waveform P50 | 250 ms waveform P50 |
| --- | ---: | ---: | ---: | ---: | ---: |
| New phone | 512 | 8.6% | 8.6% | −57.34% | −30.41% |
| Sustained vowel | 114 | 38.6% | 38.6% | −39.15% | −8.91% |
| Sentence start | 106 | 8.5% | 8.5% | ≈0% | ≈0% |
| Overlap | 125 | 5.6% | 6.4% | −67.85% | −40.25% |
| Post-speech quiet | 30 | — | — | — | — |

Buckets may overlap. All events count for identification. Waveform and spectral ratios exclude windows below −60 dBFS, including all 30 quiet examples. Quiet reconstruction RMS error was 0.0293 and 0.0169 respectively on the normalized scale. The model received no silence labels for abandoned utterances. This screen cannot certify false starts, onset coverage, abandonment or stop latency.

| 100 ms new-phone rendering | Spectral distance ↓ | P50 reduction ↑ | Pooled reduction ↑ |
| --- | ---: | ---: | ---: |
| Silence | 1.000 | 0% | 0% |
| Repeat last 40 ms | 1.753 | −61.58% | −123.92% |
| Burg 32 | 0.999 | ≈0% | −0.02% |
| Burg 128 | 1.034 | −0.01% | −29.46% |
| Burg 256 | 1.032 | −0.14% | −21.38% |
| ASR control | 1.774 | −45.57% | −103.78% |
| Long context | 1.501 | −57.34% | −38.32% |
| Diagnostic phone and duration | 1.792 | −43.56% | −103.13% |
| Diagnostic future acoustics | 0.612 | −85.80% | −94.94% |

These 497 active new-phone events form a separate panel from the original seven waveform targets. The spectral distance averages normalized magnitude error at four STFT resolutions. The first diagnostic substitutes the true phone's training template for its aligned interval and uses prior acoustics elsewhere. The second gives the renderer the true window's envelope, energy, voicing and estimated pitch directly. It bypasses the phone template. Neither receives the true waveform phase. Their difference includes renderer and timing errors. It cannot isolate an irreducible physical limit.

## Original benchmark retained

The original 22,358 sentence-filtered windows replayed on 16 development speakers. A2 is a separate 559-window screen. Its weights have only four trained heads. The original 100 ms windows, filtered population and exact sample metric remain unchanged.

| Horizon | Target P50 | Original P50 | Original pooled | A2 screened P50 |
| --- | ---: | ---: | ---: | ---: |
| 5 ms | 90% | 36.29% | 43.84% | 38.10% |
| 10 ms | 85% | 16.67% | 25.09% | 21.42% |
| 20 ms | 75% | 2.18% | 8.66% | 2.65% |
| 40 ms | 65% | −0.014% | 1.28% | −0.074% |
| 80 ms | 55% | −0.010% | 0.010% | — |
| 100 ms | 50% | −0.007% | −0.016% | — |
| 250 ms | 25% | −0.005% | −0.013% | — |

## Timing and integrity

The digital stream consumes 80 PCM16 samples per step. Every 20 ms it produces a 40 ms forecast, retaining the first 20 ms for emission. Two staggered causal key/value caches bound history at eight seconds. The state after a cache expires covers at least four seconds. The event scorer instead starts a new fixed window per event, rendering its trajectory from the prefix. The two render paths must be scored separately.

On one ten-second input, a cached CPU run took 4.93 ms and 4.98 ms at P95 per 20 ms update, at 100 and 250 ms respectively. Before caching it took 26.22 and 22.67 ms. This is a processing observation on one machine. It excludes device latency and cannot establish net audible lead. The Chrome lab retains the original short-context predictor. The new experimental model stays offline.

The independent CPU replay on a second host recomputed the gate from the same anonymized per-event scores. It reproduced all four meeting failures and the pooled failure. This verifies aggregation only. No sealed data was used.

| Input | SHA-256 |
| --- | --- |
| Plan | e97071b0d1461389e5fa85e3fdc92672e78f040e7ffc2d06125a9d0c74be7d91 |
| Targets | 215b1003474bd5e73f1ff2068320ad61421f4d11ad0bc342ac125cb382eff5a5 |
| Development checkpoint | 6e9f3fab7a9080d5d0a259f23de0399b84ed0c79b65f717ae89062edcb747e4f |
| Anonymized 100 ms paired scores | ef4afc1e5d2d552ca7bf0a32bd364ce0226df77cf7410056a7c4ac41b47fb728 |

## Reproduce the screen

Run from this directory with Node 22 and Python 3.13. Set AMI to the existing local AMI training
and development root with split.json, segments.json, segments/*.s16 and notes/manual.zip.
Use a fresh private run directory outside Git. Do not copy the sealed directory. The independent
test host only needs verify.py and the anonymized JSON. Keep model weights, speech and labels private.

```sh
RUN="$(mktemp -d)"
python3 -m venv "$RUN/env"
. "$RUN/env/bin/activate"
python -m pip install numpy==2.2.3 scipy==1.15.2 torch==2.9.1 pocketsphinx==5.1.1 scikit-learn==1.9.0
export OPENBLAS_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1 OMP_NUM_THREADS=1
python align.py "$RUN/labels"
python acoustics.py "$RUN/features"
python events.py "$RUN"
python slow.py "$RUN" --device mps --steps 600 --frames 400 --batch 6
python score_events.py "$RUN"
python verify.py "$RUN/paired.json" > "$RUN/anonymous.json"
python verify.py < "$RUN/anonymous.json" > "$RUN/check.json"
python units.py "$RUN"
python test_stream.py
node --test ../../../tests/jinxycat-{waveform,digital}.test.mjs
node evaluate.mjs "$RUN/labels/mask.json" > "$RUN/canonical.json"
node evaluate.mjs "$RUN/labels/mask.json" gated.mjs 40 5,10,20,40 > "$RUN/gate.json"
```

The training run used Apple MPS. CPU and CUDA are selectable for separate runs.
Checkpoint bytes and timings may vary across devices. The A2 command additionally needs
the existing pinned weights described in [the original benchmark](MOONSHOT.md).
Read report.json for every regime, paired.json for individual scored windows and units.json
for the exploratory acoustic-unit control.

For a mono signed 16-bit little-endian 16 kHz input whose length is a multiple of 80 samples,
run the offline stream below. The first forecast covers sample 320 plus the requested horizon.
It writes a timing receipt to stderr. The horizon is measured from the last input sample boundary.

```sh
python stream.py "$RUN/slow.pt" 100 < input.s16 > forecast.s16
```

The JavaScript evaluator and digital pipe also accept modules exporting createPredictor(ms).
The returned step(frame) gets a private 80-sample Float32Array and emits an 80-sample forecast.
Run one streaming horizon per evaluator process. The historical grid begins 64 samples into
each retained segment. Each segment gets a fresh state. The original predict(past, ms) API still works.
