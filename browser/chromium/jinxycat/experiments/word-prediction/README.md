# Word prediction (experiment)

Not used by any product. It asks whether Jinxycat can know the word a person will be saying 100 ms from now,
when they are expected to say one of a few known phrases. The goal is 80% right.

`match.py` compares sound directly with the phrases. It has no speech recogniser. Everyday words compete with the
phrases, so it can also answer "none of these".

```bash
python3 make_speech.py /tmp/speech   # makes the practice speech with this Mac's voices, silently
python3 match.py /tmp/speech         # needs numpy
```

## Result, 2026-12-23

Four film titles expected at a time, two sets of four, four computer voices that were not used to build it:

| Said | Right at every moment | Right when a new word is about to start | Moments it can guess and stay 80% right |
| --- | --- | --- | --- |
| The title alone | 77% | 71% | 95% |
| "What about" + title | 69% | 50% | 65% |
| "Um, let's go with" + title | 68% | 46% | 55% |

The goal is not met. These numbers are probably optimistic:

- Every voice is a computer voice. No person has been tested.
- The settings, and the confidence level behind the last column, were chosen on the same four voices and titles.
- The practice talk includes "What about", but not "let's go with".
- The first two columns take its best phrase guess, even where "none of these" scored higher.
- False guesses during ordinary talk are not counted, except in the lead-in words for the last column.
- The time it takes to run is not taken off the 100 ms. It runs on finished clips, not on a live microphone.
- With few phrases, some words can be guessed from the list alone.
