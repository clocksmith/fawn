// Statistics of paired blocks: every block holds one process of each arm.

/** Two-sided 95% points of Student's t by degrees of freedom. */
const T_95 = { 4: 2.776, 5: 2.571, 7: 2.365, 9: 2.262, 11: 2.201, 15: 2.131, 19: 2.093 };

/** The sample at rank floor(q * n). */
function quantile(samples, q) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

/**
 * The order of the four arms in a block. Over every four blocks each arm takes each place once
 * and follows each other arm once.
 */
function armOrder(block) {
  return [0, 1, 3, 2].map(index => (index + block) % 4);
}

/** Geometric mean of numerator / denominator over blocks, with its 95% interval. */
function pairedRatio(numerators, denominators) {
  const n = numerators.length, t = T_95[n - 1];
  if (n !== denominators.length || !t) throw new Error(`no 95% point for ${n} against ${denominators.length} blocks`);
  const logs = numerators.map((value, i) => Math.log(value / denominators[i]));
  const mean = logs.reduce((a, b) => a + b) / n;
  const half = t * Math.sqrt(logs.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (n - 1) / n);
  return { ratio: Math.exp(mean), low: Math.exp(mean - half), high: Math.exp(mean + half) };
}

/** Largest difference between two outputs, relative to the largest reference value. */
function largestDifference(output, reference) {
  if (output.length !== reference.length) return Infinity;
  let scale = 0, difference = 0;
  for (let i = 0; i < reference.length; ++i) {
    scale = Math.max(scale, Math.abs(reference[i]));
    const d = Math.abs(output[i] - reference[i]);
    if (Number.isNaN(d)) return Infinity;
    difference = Math.max(difference, d);
  }
  return difference === 0 ? 0 : difference / scale;
}

/**
 * Applies the frozen rule to one candidate. `speedup` is Dawn's time over the
 * candidate's; `tail` and `memory` are the candidate's over Dawn's.
 */
function judge({ noise, speedup, tail, memory, correct }, rule) {
  if (!correct) return 'wrong output';
  if (noise.low < rule.noiseLow || noise.high > rule.noiseHigh) return 'withheld: Dawn differs from itself';
  if (speedup.high < 1) return 'slower';
  if (speedup.low <= 1) return 'level';
  const unmet = [
    speedup.low < rule.speedupLow && 'speedup',
    tail.high > rule.tailHigh && 'p95',
    memory.high > rule.memoryHigh && 'memory',
  ].filter(Boolean);
  return unmet.length ? `faster, bar not met: ${unmet.join(', ')}` : 'win';
}

export { armOrder, judge, largestDifference, pairedRatio, quantile };
