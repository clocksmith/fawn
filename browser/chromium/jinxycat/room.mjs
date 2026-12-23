// Works out when each person starts and finishes a line, in a room, from 16 kHz mono 16-bit sound. Sound stays in memory.
// For sending whole lines to be understood. It waits for a pause, so it must not decide when a live second voice stops.

export const RATE = 16000;
const FRAME = 480; // 30 ms

export function createSegmenter({ onSpeech, onStart = () => {}, onLevel = () => {}, isTalking = () => false, isAsking = () => false, onPause = null, pauseMs = 240, startMs = 90, endMs = 600, padMs = 300, maxMs = 4800 }) {
  let rest = new Int16Array(0);
  let floor = 120;
  let loud = 0;
  let quiet = 0;
  let speaking = false;
  let before = [];
  let held = [];
  let clock = 0; // ms of audio seen
  let began = 0;
  let levels = [];
  let peak = 0; // how loud this voice has been lately

  function frame(samples) {
    let sum = 0;
    for (const value of samples) sum += value * value;
    const level = Math.sqrt(sum / samples.length);
    // While she talks, a little of her own voice leaks back, so only clear, lasting speech interrupts.
    const over = isTalking();
    // Once she has asked something, a short, quiet “yes” over the end of her own sentence is the likeliest answer.
    const asked = over && isAsking();
    const gate = asked ? Math.max(450, floor * 4) : over ? Math.max(900, floor * 6) : Math.max(260, floor * 3);
    const enough = asked ? Math.max(150, startMs) : over ? Math.max(270, startMs) : startMs;
    // In a noisy room it never gets quiet, so a line also ends when the voice falls well below its own level.
    peak = speaking ? Math.max(level, peak * 0.995) : 0;
    const voiced = level > (speaking ? Math.max(gate * 0.6, peak * 0.22) : gate);
    if (!speaking && !voiced && !over) floor = floor * 0.97 + level * 0.03;
    onLevel(Math.min(1, level / 6000), speaking);
    clock += 30;
    if (!speaking) {
      before.push(samples);
      if (before.length > (padMs + enough) / 30) before.shift();
      loud = voiced ? loud + 30 : 0;
      if (loud >= enough) {
        speaking = true;
        quiet = 0;
        levels = [];
        began = clock - loud;
        held = before;
        before = [];
        onStart();
      }
      return;
    }
    held.push(samples);
    levels.push(level);
    quiet = voiced ? 0 : quiet + 30;
    const full = held.length * 30 >= maxMs;
    // Sound that never pauses is a fan: learn its level instead of listening to it forever. Talk has gaps between words,
    // so its quietest moments, and not its usual level, are the noise of the room.
    // When people take turns quickly the gaps are short. A short line, such as a yes, still gets the full wait.
    const long = clock - began;
    if (quiet >= (long > 4000 ? endMs * 0.4 : long > 1800 ? endMs * 0.6 : endMs)) finish();
    else if (onPause && quiet === pauseMs && !over && clock - began - quiet >= 500) onPause(joined(held));
    else if (full) {
      floor = Math.max(floor, [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 20)]);
      cut();
    }
  }
  // Somebody who goes on and on is cut at the quietest moment of the last two and a half seconds, not in the middle of a word.
  function cut() {
    const first = held.length - levels.length;
    let at = levels.length;
    let least = Infinity;
    for (let i = Math.max(0, levels.length - 85); i + 5 < levels.length; i += 1) {
      const sum = levels.slice(i, i + 5).reduce((a, b) => a + b, 0);
      if (sum < least) [least, at] = [sum, i + 2];
    }
    const later = held.slice(first + at);
    const after = levels.slice(at);
    held = held.slice(0, first + at);
    const end = clock;
    clock -= later.length * 30;
    finish();
    clock = end;
    // What is left goes on as the next line, if it is still a voice and not the noise just learned.
    if (after.filter((level) => level > Math.max(260, floor * 3) * 0.6).length * 30 < startMs) return;
    speaking = true;
    quiet = 0;
    held = later;
    levels = after;
    began = clock - later.length * 30;
  }
  function joined(parts) {
    const pcm = new Int16Array(parts.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of parts) {
      pcm.set(part, at);
      at += part.length;
    }
    return pcm;
  }
  function finish() {
    if (!speaking) return;
    const pcm = joined(held);
    speaking = false;
    loud = 0;
    held = [];
    onSpeech(pcm, { beganMs: began, endedMs: clock, quietMs: quiet });
  }
  return {
    push(chunk) {
      const all = new Int16Array(rest.length + chunk.length);
      all.set(rest);
      all.set(chunk, rest.length);
      let at = 0;
      for (; at + FRAME <= all.length; at += FRAME) frame(all.slice(at, at + FRAME));
      rest = all.slice(at);
    },
    flush: finish,
    get speaking() {
      return speaking;
    },
    // How long it has been quiet inside the line being heard. With `onPause`, a line that is already whole can be ended here
    // with `flush` instead of after the full wait.
    get quietMs() {
      return speaking ? quiet : 0;
    },
    // Drop whatever was being heard, such as our own voice.
    reset() {
      speaking = false;
      loud = 0;
      held = [];
      before = [];
      rest = new Int16Array(0);
    },
  };
}

// Where in a line somebody else may have taken over: the middle of each pause, in samples. A line ends only after a long
// pause, so people who take turns quickly end up in one. Both sides must hold enough of a voice to tell whose it is.
export function pauses(pcm, { pauseMs = 210, sideMs = 600 } = {}) {
  const levels = Array.from({ length: Math.floor(pcm.length / FRAME) }, (_, i) => {
    let sum = 0;
    for (let k = i * FRAME; k < (i + 1) * FRAME; k++) sum += pcm[k] * pcm[k];
    return Math.sqrt(sum / FRAME);
  });
  const top = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.9)] ?? 0;
  const voiced = levels.map((level) => level > Math.max(150, top * 0.08));
  const cuts = [];
  let side = 0; // how much voice since the last cut
  let end = -1; // the last frame with a voice
  voiced.forEach((on, i) => {
    if (!on) return;
    const after = voiced.slice(i).filter(Boolean).length * 30;
    if (end >= 0 && (i - end - 1) * 30 >= pauseMs && side >= sideMs && after >= sideMs) {
      cuts.push(Math.round((end + 1 + i) / 2) * FRAME);
      side = 0;
    }
    side += 30;
    end = i;
  });
  return cuts;
}

// Remembers what she said last, to recognise a scrap of it coming back through the microphone.
export function createEcho(now = () => Date.now()) {
  let line = new Set();
  let until = 0;
  const words = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').split(' ').filter(Boolean);
  return {
    said(text) {
      line = new Set(words(text));
      until = Infinity;
    },
    ended: () => (until = Math.min(until, now() + 1500)),
    is: (text) => now() < until && words(text).length > 0 && words(text).every((word) => line.has(word)),
  };
}
