# Spontaneous speech, digital qualification

The question is whether a model can anticipate the identity and acoustics of a new sound at least 100 ms before onset on held-out speech. This screen cannot qualify audible anticipation.

## Frozen inputs

* Retain targets.json, the original AMI split and checksum, evaluate.mjs, its 100 ms windows and its seven unaligned sample-error medians and pooled errors. Train and development must have no meeting series or global speaker in common. Read only explicitly listed train/dev headsets. Recheck connected components from corpusResources/meetings.xml before expansion. No training access to the sealed set. Reserve a separate evaluator account or host for any future sealed run.
* Development uses the existing normalized unseen-sentence filter. Align transcript words offline with PocketSphinx, reject missing dictionary entries and failed alignments, and report coverage. These are estimated labels. Keep annotations, other headsets and future normalization out of candidate inference. Auxiliary channels are off until per-meeting skew and crosstalk bounds are measured. Treat 25 ms as a proposed guard only.
* A frame ends at the first unobserved sample. One 5 ms frame contains 80 samples. Every four frames, compute trailing 40 ms features and update a bounded history of up to 400 frames. Check prefix identity under future replacement, a future impulse, random chunk boundaries and ring wrap. Never reuse state across tracks or score a stale prediction.

## Development gate

* Fit the small causal Transformer first. Use the same 80-band log-mel, energy, voicing and pitch input for a short-context ablation. Predict phone, duration, energy, pitch, voicing and spectral envelope at 40, 80, 100, 150, 200, 250 and 300 ms. No unaligned long-horizon PCM training penalty in this arm. Keep direct PCM scoring. Preserve the existing 5–40 ms A2 checkpoint and the original sample predictor as distinct fast controls.
* For each aligned onset, take the last 20 ms clock tick at least H ms earlier. The target is the new phone starting in [H,H+20 ms), not the previous phone. Score a fixed 40 ms waveform beginning H ms after the cutoff, without aligning the prediction to the onset. Count unsupported or failed alignment separately. Report sustained vowels, new phones, sentence starts after >300 ms, overlaps and speech stops separately. Keep the historical waveform benchmark separate.
* Primary decision uses 100 ms new phones. Compare top-1 and negative log likelihood against a train prior and streaming ASR with causal phoneme context. Compare multi-resolution spectral distance against persistence, Burg and a rendered language control. A2 has no trained 100 ms output. Exclude diagnostics from the race. Require improved accuracy, lower NLL and lower spectral error on the same events with consistent gains across meetings. Stop scaling on a miss or an incomplete control. Do not use the sealed data to tune.
* Oracle-Ph receives future phone identity and duration. Oracle-Ph+Prosody additionally receives true prosody and envelope. Both retain causal phase. These diagnose the renderer, not an information-theoretic ceiling. Do not credit post-hoc waveform alignment or selective silence. Retain misses as zero lead, and count false starts separately.

## Lab boundary

Keep outgoing calls unchanged. Request 48 kHz, check the reported rate, retain resampling state across render quanta and count exact 240-sample gate intervals. Charge every filter delay, transport and output buffer to measured loopback. A 45 ms path limit is a proposed eligibility check, not proof of a wired connection. No hardware timing claim without loopback. Compare the prediction previously issued for now to real input. Flush on abandonment, fade over 10 ms and cap queued output at 15 ms. No audible deployment until the digital gate passes. Report both onset and steady-state lead and run blinded listening only on a qualified candidate.
