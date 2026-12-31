# Spontaneous waveform prediction

The current digital predictor missed all seven median waveform targets on sentence-filtered development audio. At 250 ms, none of 22,358 windows reached 25% error reduction.

The [longer-context follow-up](SCREEN.md) also missed its 100 ms development gate.
Its onset panel scores a different population and leaves the seven original targets unchanged.

Three [newer models trained on raw speech](#short-lead-models-trained-on-raw-speech) have higher medians at 5 to 20 ms than the current method, but none has a reliable positive lead yet.

## Owner goal, 2026-12-27

> Moonshot: predict spontaneous speech 250 ms before it's spoken.
>
> On unseen speakers and unseen sentences:
> - Median audible lead ≥250 ms; 10th percentile ≥100 ms, including processing latency.
> - ≥90% correct next-phoneme predictions at 100 ms; ≥75% at 250 ms.
> - ≤2% false starts; abandoned utterances stop within 30 ms.
> - ≥50% waveform-error reduction at 100 ms and ≥25% at 250 ms versus silence, also beating strong continuation baselines.
> - ≥90% of blind listeners perceive genuine anticipation rather than echo.
>
> No known script, future audio, or prerecorded answer.

The owner's subsequent P50 targets are in [targets.json](targets.json). Keep the full distribution and pooled error available so a silent or selectively muted predictor cannot gain credit for anticipation.

## Sentence-filtered development benchmark

The train/dev split holds out 16 speakers. `unseen.py` normalizes word spelling to lowercase alphanumeric tokens and splits at transcript sentence punctuation. It excludes exact matches to the 7,610 training sentences and subsequent copies within development. Of 1,023 development sentences, 371 were repeats, 652 remained and 611 contributed scored windows. This checks normalized sentence identity only. Punctuation and headset labels can be imperfect. This is a development set, not a sealed test.

Each scored 100 ms window and its 564 ms pre-roll fit inside one retained sentence and one annotated headset segment. The original [digital experiment](README.md) grid yielded 1,799 windows outside those boundaries, 5,121 below −60 dBFS RMS and 22,358 scored windows. The energy filter is for reporting only. The model receives a private copy of the last 1,024 samples, a horizon and nothing else. Each call returns 80 new samples. No alignment search, retiming, level fitting, script or recorded answer contributes to the score.

| Lead | P50 target | P10 | P50 | P90 | Windows meeting target |
|---:|---:|---:|---:|---:|---:|
| 5 ms | 90% | −9.62% | 36.29% | 88.78% | 8.57% |
| 10 ms | 85% | −11.29% | 16.67% | 77.17% | 4.74% |
| 20 ms | 75% | −11.76% | 2.18% | 51.82% | 1.34% |
| 40 ms | 65% | −6.11% | −0.014% | 15.36% | 0% |
| 80 ms | 55% | −0.70% | −0.010% | 0.74% | 0% |
| 100 ms | 50% | −0.52% | −0.007% | 0.42% | 0% |
| 250 ms | 25% | −0.34% | −0.005% | 0.19% | 0% |

For a target waveform y and emitted waveform x, error reduction is 100 × (1 − ‖x − y‖² / ‖y‖²). An independent diagnostic bounds how much changing volume alone could help. The largest possible reduction over all nonnegative gains is 100 × max(0, cosine(x,y))². The median upper bound was 0.0004% at 100 ms and rounded to 0.0000% at 250 ms. Changing the output level cannot close the gap. This diagnostic uses the future target only after inference and never changes the signal or the official score.

## Alternative predictors

Triangle 8 tested four offline models on identical windows within each comparison. All used the same 64 ms audio context. These screens guide experiments. They offer no guarantee of generalization to a new test set.

A1 and A2 use a 614,848-parameter neural network to blend eight proposals from Burg autoregression (orders 32, 128, 256), pitch repetition and the current predictor. The gate learns on 80 of the 96 training speakers. A1 used 50,000 training cutoffs. A2 used 110,000, added dropout and removed log compression from the relative error loss. The other 16 training speakers guided model selection. Development speakers are separate from both groups.

The short comparison used every 40th eligible window, 559 windows across 350 sentences and 16 development speakers. Entries are percent error reduction. Negative values mean silence would have done better.

| Lead | Current P50 | A1 P50 | A2 P50 | Current P10 | A2 P10 | A2 P90 | A2 hitting target |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 5 ms | 34.00 | 38.28 | 38.10 | −10.88 | −3.08 | 90.41 | 10.20% |
| 10 ms | 14.49 | 18.35 | 21.42 | −11.56 | −3.96 | 80.36 | 6.62% |
| 20 ms | 0.73 | 0.46 | 2.65 | −11.83 | −6.29 | 53.16 | 2.68% |
| 40 ms | −0.20 | −0.68 | −0.07 | −7.77 | −5.93 | 16.51 | 0% |

A2 emitted nonzero PCM16 in all 559 windows at each short lead. Quantization changed the displayed medians by less than 0.01 percentage points. A larger A1 check on every tenth window (2,236 windows, 518 sentences) gave 40.00% vs 35.24% at 5 ms and 19.05% vs 15.63% at 10 ms. A2 has only the smaller development screen.

B1 extrapolates stable low harmonics. B2 extrapolates individual spectral peaks with gains fitted by phase stability. Both had zero median improvement at 80, 100 and 250 ms on the 2,236-window screen. Neither hit any long-lead target. Counts below include only completely silent PCM16 windows, even when the target contains speech.

| Lead | Current silent | B1 silent | B2 silent |
|---:|---:|---:|---:|
| 80 ms | 21 | 945 | 951 |
| 100 ms | 45 | 1,160 | 1,307 |
| 250 ms | 51 | 1,983 | 2,236 |

B2 fitted zero gain in every 250 ms bin. Discard it as a 250 ms predictor. A2 is available for explicit digital experiments at 5, 10, 20 and 40 ms. Its longer leads use the current coefficients unchanged. The Chrome model and call path are unchanged.

## Digital timing and accuracy

`paced.mjs` replays two seconds from the first qualifying span per development speaker with one second of zeros after each clip. It sends mono PCM16 at 16 kHz through the real `digital.mjs` stdin/stdout path in 5 ms blocks. The clock starts after the child is spawned. Availability measures time from receipt of the complete output block until the nominal start of the target, including remaining worker initialization, scheduler jitter, compute and pipe delays. The parent checks byte counts and independently scores the returned samples.

| Model | Requested | Rate | Availability P10 / P50 | Late / scored blocks | Target already sent | Pooled PCM16 reduction |
|---|---:|---:|---:|---:|---:|---:|
| Current | 250 ms | 1× | 248.821 / 249.289 ms | 0 / 9,537 | 0 | −0.006% |
| Current | 100 ms | 1× | 98.766 / 99.250 ms | 21 / 9,567 | 18 | −0.125% |
| Current | 250 ms | 1.2× | 207.169 / 207.659 ms | 0 / 9,537 | 0 | −0.006% |
| Current | 10 ms | 1× | 8.748 / 9.216 ms | 18 / 9,585 | 12 | 41.54% |
| Neural A1 | 10 ms | 1× | 6.591 / 7.940 ms | 322 / 9,585 | 283 | 43.40% |
| Neural A2 | 10 ms | 1× | 6.373 / 8.151 ms | 97 / 9,585 | 82 | 44.46% |

These are individual runs on a shared machine. The pooled score includes transition silence, weights loud samples more heavily and counts all returned forecasts, even late ones. It cannot be compared directly with the window medians. At 1.2×, 250 ms of source audio takes 208.33 ms of wall time. This tests input throughput only.

The additional `deadlineReductionPct` score substitutes zero for each forecast received at or after its deadline or after the corresponding target was sent. All target samples stay in the denominator. A repeat 250 ms run had 249.299 ms median availability, zero misses and −0.006% reduction after enforcing deadlines. In the 10 ms A1 repeat, 231 blocks were late and the pooled reduction fell from 43.40% to 42.71% with deadline enforcement. The 10 ms A2 run scored 44.02% with the same rule. Although the short predictor improved accuracy, 97 late blocks in that run would have missed real-time playback.

## Short-lead models trained on raw speech

Three small streaming models were trained from scratch to find the longest lead that is reliably useful. **None has a reliable positive lead yet.** Each model hears raw 16 kHz audio up to a cutoff, blends five continuation proposals (the current predictor's method, pitch repetition, and Burg autoregression of orders 32, 128 and 256) and adds a learned correction. They differ in how they remember the past: a recurrent network (GRU), dilated convolutions (TCN), or the same convolutions with attention over the last 250 ms of sound (lag attention).

All three, plus fresh fits of the current predictor's method and of an A2 network, learned from the same twelve AMI meetings with 48 speakers. AMI headset tracks are blanked in places. Leaving those stretches out left about 48 minutes of usable speech. The scoring rules and model settings were frozen before training, and each model was scored once with its final weights.

The test used 588 windows of 100 ms, 49 from each of 12 speakers in three other AMI meetings. Exact repeats of training sentences were removed. Entries are median error reduction in percent, except the last column.

| Lead | P50 target | Current method, refitted | A2, refitted | GRU | TCN | Lag attention | Lag attention P10 |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 5 ms | 90 | 47.29 | 53.26 | 55.78 | 55.70 | 58.27 | 0.49 |
| 10 ms | 85 | 23.56 | 30.07 | 32.86 | 33.51 | 36.23 | −1.20 |
| 20 ms | 75 | 4.20 | 7.56 | 8.85 | 8.81 | 10.61 | −3.93 |
| 40 ms | 65 | 0.12 | 0.19 | 0.37 | 0.37 | 0.48 | −2.89 |
| 80 ms | 55 | −0.01 | 0.00 | 0.00 | 0.00 | 0.00 | −0.77 |
| 100 ms | 50 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | −0.52 |
| 250 ms | 25 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | −0.13 |

These windows differ from the development windows above, so the two tables cannot be compared.

A lead counts as reliable here when the lower limit is at least 25% for P50 and −5% for P10, in clean sound and in quiet room noise, and the model beats every simple continuation method. The limits treat speakers as the unit and are corrected for three models at eight leads. This working rule does not replace the targets. For lag attention in clean sound:

- **5 ms, not settled:** the P50 limit was 48.7%, but the P10 limit was −5.9%.
- **10 ms, not settled:** the P10 limit was −3.2%, but the P50 limit was 23.3%.
- **20 ms and longer:** it falls short, as do the other two models.

Lag attention was the best of the three. Its median beat the refitted A2 by 5.0 points at 5 ms (lower limit 1.1) and 6.2 points at 10 ms (lower limit 1.4). It still failed the rule set in advance for moving on. At 10 ms the only miss in that rule was that its output during pauses was 0.4 dB louder than A2's. With no reliable positive lead, the three meetings reserved for a final test would have stayed unopened anyway.

It does best inside steady voiced sounds and worst at hisses and at speech that starts after silence:

| Lag attention P50 | 5 ms | 10 ms | 20 ms |
|---|---:|---:|---:|
| Steady voiced sounds | 77.8 | 59.0 | 30.6 |
| Speech starting after silence | 27.5 | 10.9 | 0.8 |
| Hisses | 11.2 | 2.6 | 0.3 |

**Stops miss the 30 ms goal.** Speech was cut off suddenly in 96 clips, 95 of them with audible output before the cut. The table gives the share in which lag attention fell silent within 30 ms, with the slowest stop in brackets. This is the model's raw output with no separate stop control, timed from the cut until it stays below −60 dBFS. A forecast made 5 or 10 ms ahead has also already played up to 5 or 10 ms of speech that never came by the time of the cut.

| Background | 5 ms lead | 10 ms lead |
|---|---:|---:|
| No noise | 45% (65 ms) | 42% (65 ms) |
| Room noise at −57 dBFS | 83% (70 ms) | 86% (65 ms) |
| Room noise at −50 dBFS | 46% (495 ms) | 73% (490 ms) |

There were no false starts in 84 real pauses across 12 speakers, in room noise at −57 or −50 dBFS. That is too few to prove the 2% limit. Even if all 84 pauses were independent, the upper limit would be 3.5%, and with only 12 speakers the true uncertainty is wider.

Each model needed at most 1.04 ms per 5 ms block (P95, one processor thread, desktop computer). All timing is digital and leaves out microphone, speaker and system delays. Because of the blanked tracks, the results do not show how the models behave with a live microphone. A second, separately written program reproduced every window score to within 10⁻¹¹ points. Stops and false starts were scored by one program only. The three test meetings have now been used to compare models, so any later model tested on them must count as a further comparison. Weights, recordings and training code remain local.

### Do more training voices help?

**Only a little.** The lag attention model was trained again on three and on nine of the twelve training meetings, with 12 and 36 speakers, and tested on three meetings that it had not heard. Four such rounds tested each of the 48 speakers once. These tests stay inside the training meetings, so they show a direction and are not a lead result.

Entries are each speaker's median error reduction in percent, averaged over the speakers, in clean sound. The gain compares nine meetings with the better of the two trainings on three meetings.

| Lead | Nine meetings, 7,500 steps | Three meetings, 2,500 steps | Three meetings, 7,500 steps | Gain in points (95% interval) |
|---:|---:|---:|---:|---:|
| 5 ms | 56.07 | 54.37 | 52.25 | 1.70 (1.07 to 2.32) |
| 10 ms | 36.78 | 34.52 | 30.94 | 2.26 (1.55 to 2.97) |

The rule set in advance asked for a gain of at least 3 points at one of these leads. The gain appeared in all four rounds, but at both leads it is smaller than that. Collecting more recordings is therefore not the next step. With three meetings, the longer training did worse than the short one, by 2.1 points at 5 ms and 3.6 at 10 ms. That is overfitting.

In room noise at −57 dBFS there were no false starts in 356 real pauses from the 48 speakers. Pauses of one speaker are not independent and 48 speakers are too few, so this does not prove the 2% limit. Stops still miss the 30 ms goal. With nine meetings, 83% at 5 ms and 86% at 10 ms came within 30 ms in the same noise, and 56% and 67% without noise.

Any two of the nine-meeting sets share six meetings, so the intervals are somewhat too narrow. This part tested only one model size; the next one tests a larger model.

### Does changing the model help?

**Only one of three changes helps, and only a little.** Each change was trained in the same four rounds, on nine meetings for 7,500 steps. This again shows a direction and is not a lead result. The gain is measured against the mean of two trainings of the unchanged model that differ only in their random start. Those two differed by 0.15 points at 5 ms and 0.11 at 10 ms.

Gains are in points, with intervals corrected for six comparisons (one-sided 0.05/6 at each end):

| Change | 5 ms | 10 ms |
|---|---:|---:|
| Four looks back instead of one, each with 17 filter taps instead of 5 | 1.29 (0.57 to 2.00) | 1.13 (0.35 to 1.91) |
| Wider network, 192 channels instead of 128 | 0.21 (−0.42 to 0.85) | −0.02 (−0.59 to 0.55) |
| No training on leads of 40 ms and longer | 0.16 (−0.30 to 0.63) | 0.13 (−0.31 to 0.57) |

The rule set in advance asked for a gain of at least 1.5 points at one of these leads, so none of the three moves on to the test meetings. The first change reached 57.43% at 5 ms and 37.96% at 10 ms, against targets of 90% and 85%. It gained in all four rounds and by about as much in room noise at −57 dBFS. At 5 ms without noise, 4.3 points fewer of its stops came within 30 ms, which is inside the limit of 5 points set in advance. The wider network was also up to 0.3 dB louder in pauses, more than the 0.2 dB allowed.

None of the three had a false start in the same 356 pauses. A second, separately written program read the same model outputs and reached the same values and decisions. Neither more voices, nor a wider network, nor training on short leads alone brings the targets closer by much, so this kind of model appears to be near its limit on these recordings.

## How well do the words and sounds so far predict the next sound?

Suppose a system had heard everything perfectly up to now. How often could a language model name the sound spoken 100 or 250 ms later? The goals in [targets.json](targets.json) are 90% and 75%. Two local language models received the speaker's own last 80 words as text and the sounds so far in the current word, at 576 moments per lead (1,152 in all) from 12 AMI speakers. Entries are the percentage of sounds named correctly, with 95% intervals over speakers.

| Information given | 100 ms | 250 ms |
|---|---:|---:|
| Current sound, no language model | 10.1 (7.3 to 12.8) | 9.2 (6.4 to 12.0) |
| Qwen3-4B | 25.9 (20.7 to 31.0) | 9.5 (7.6 to 11.5) |
| gemma-3-270m | 25.9 (20.3 to 31.5) | 11.5 (9.0 to 14.0) |
| Qwen3-4B, told how many sounds ahead | 44.3 (38.4 to 50.1) | 24.5 (19.7 to 29.3) |
| gemma-3-270m, told how many sounds ahead | 42.5 (36.5 to 48.6) | 21.5 (16.8 to 26.2) |
| The true coming sounds without their timing, no language model | 52.8 (49.4 to 56.1) | 33.0 (28.0 to 37.9) |

The main result is Qwen3-4B, told how many sounds ahead:

- **100 ms:** This model falls short, wherever the probability we did not work out belongs. That share was 17.0%. The upper limit with it is 86.9%, below the goal of 90%.
- **250 ms:** This model, searched this deep, falls short. A search twice as deep changed 1 of 36 practice answers. 35.9% of the probability was never worked out, and we did not rule that out.

It named 22.8% of the first sounds of words and 53.1% of later ones at 100 ms, and 14.4% and 28.6% at 250 ms. The shares of the probability not worked out in the other language model rows, at 100 and 250 ms, were 18.3% and 38.7% for Qwen3-4B, 17.1% and 42.8% for gemma-3-270m, and 15.6% and 39.9% for gemma-3-270m told how many sounds ahead.

The test uses text only, so it sets no limit for a model that hears the sound. The sound labels come from an aligner that saw the whole recording. The intervals are not corrected for the number of comparisons. The language models may have met these public transcripts in their own training, which was not checked. The results do not show that one language model is better than the other.

An earlier attempt stopped at the 13th moment without a score because 128 of the 1,152 moments saw one audio sample past the cutoff. That was corrected before this run. In a rehearsal, the two rows without a language model were computed for the scored moments into a file that was deleted unread. Search depth, temperature and word-frequency weight were chosen before the correction and kept. A check of the search by plain sampling covered gemma-3-270m on practice rows only and does not strengthen the 250 ms result.

## What a digital pass would mean

Time of arrival alone cannot establish that the sound matched. Audible lead needs a score for the matched speech event at the output, after processing and playback delays. Under the digital-only constraint the tests stop at receipt of PCM bytes. The available AMI transcripts mark words, not individual phonemes. Neither word recognition nor dictionary pronunciation is accepted for the phoneme gate. The artificial cut and silence tests do not establish real false starts or abandonment behavior. The synthetic tail measurement starts at the input cut and excludes any previously queued forecasts. No listener verdict is inferred from these measurements.

## Reproduce

Use the AMI layout in [README.md](README.md) plus the manual annotations in `notes/manual.zip`. Keep generated masks, recordings and result files outside the repository. The predictor can be replaced with a reviewed, stateless local module exporting `predict(past, ms)`. A stride greater than one is for screening only.

```sh
python3 unseen.py > /tmp/ami-windows.json
node candidate-check.mjs
node evaluate.mjs /tmp/ami-windows.json
node paced.mjs /tmp/ami-windows.json 250 1
node paced.mjs /tmp/ami-windows.json 100 1
node paced.mjs /tmp/ami-windows.json 250 1.2
node --test ../../../tests/jinxycat-{waveform,digital}.test.mjs
```

A2 requires the exact local [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/corpus/) derived weights (CC BY 4.0). The loader checks SHA-256 and fails if the checkpoint is missing or different. The default file is `~/.local/share/deco/speech/jinxycat-work/triangle8/a2/candidate.bin`. Set `JINXYCAT_GATE` to use another copy of that file. The checkpoint, training scripts and other experimental variants remain local. The baseline commands above run independently of these weights.

```sh
node candidate-check.mjs gated.mjs
node evaluate.mjs /tmp/ami-windows.json - 40 5,10,20,40
node evaluate.mjs /tmp/ami-windows.json gated.mjs 40 5,10,20,40
node paced.mjs /tmp/ami-windows.json 10 1 gated.mjs
node digital.mjs 10 gated.mjs < input.s16 > forecast.s16
```
