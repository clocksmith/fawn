// Scene cadence is independent of input. Each scene shows its full field before the mark
// gathers late in the hold; input keeps each scene's response through every blend.
import { SCENES, SCENE_ORDER, sceneWeights } from './fawn-scenes.js';
const CYCLE_POLICY = Object.freeze({
  version: 15,
  formation: Object.freeze({ introHoldS: 3.5, delayS: 2.5, settleS: 2, responseRate: 4, interaction: 'local' }),
  // One step for the clock, the forces and the fields: a stalled frame slows all three together.
  maxDtS: 0.033,
  chosenS: 4,
  hurry: 3,
});
// Quintic smootherstep: zero velocity and acceleration at each end of the lerp.
function smootherstep(progress) {
  return progress ** 3 * (progress * (progress * 6 - 15) + 10);
}
// Left alone, scenes follow their order. A chosen scene is reached directly from wherever the
// material is: choosing the scene just left plays the change backwards, and a third choice
// hurries the current change to its end first, so nothing ever jumps.
function createCycleClock() {
  let elapsed = 0, held = 0, progress = 0, current = 0, next = 1, durationS = null;
  const scene = index => SCENES[SCENE_ORDER[index]];
  function begin(destination, seconds) {
    next = destination;
    progress = 0;
    durationS = seconds;
  }
  function settle(index) {
    current = index;
    next = SCENE_ORDER.indexOf(scene(index).next);
    held = progress = 0;
    durationS = null;
  }
  function state() {
    const transitioning = durationS !== null, effect = SCENE_ORDER[current], arriving = SCENE_ORDER[next];
    const blend = smootherstep(progress);
    return {
      elapsedS: elapsed,
      phaseS: transitioning ? scene(current).holdS + progress * durationS : held,
      index: current,
      effect,
      next: arriving,
      transitioning,
      blend,
      weights: sceneWeights(effect, arriving, blend, transitioning),
    };
  }
  return {
    advance(dt, pinnedScene = null) {
      if (!Number.isFinite(dt) || dt < 0) throw new Error(`Invalid cycle timestep: ${dt}`);
      const chosen = pinnedScene ? SCENE_ORDER.indexOf(pinnedScene) : -1;
      let left = dt, started = false, completed = false;
      elapsed += dt;
      while (left > 0) {
        if (durationS === null) {
          if (chosen === current) break;
          if (chosen >= 0) begin(chosen, CYCLE_POLICY.chosenS);
          else {
            const wait = scene(current).holdS - held;
            if (left < wait) { held += left; break; }
            left -= wait;
            begin(next, scene(current).transitionS);
          }
          started = true;
          continue;
        }
        const back = chosen === current;
        const rate = chosen >= 0 && !back && chosen !== next ? CYCLE_POLICY.hurry : 1;
        const need = (back ? progress : 1 - progress) * durationS / rate;
        if (left < need) { progress += (back ? -1 : 1) * left * rate / durationS; break; }
        left -= need;
        settle(back ? current : next);
        completed = !back;
      }
      return { ...state(), started, completed };
    },
    state,
    reset() {
      elapsed = 0;
      settle(0);
    },
  };
}
export { CYCLE_POLICY, smootherstep, createCycleClock };
