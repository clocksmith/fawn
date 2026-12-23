// node judge.mjs results-linux.json : applies the rules in CRITERIA.md to one published round
import { readFileSync } from 'node:fs';
const median = (list) => {
  const a = [...list].sort((x, y) => x - y), half = a.length >> 1;
  return a.length % 2 ? a[half] : (a[half - 1] + a[half]) / 2;
};
const mean = (list) => Math.exp(list.reduce((sum, x) => sum + Math.log(x), 0) / list.length);
const verdict = (pass) => (pass ? 'PASS' : 'FAIL');
const { runs } = JSON.parse(readFileSync(process.argv[2]));
const c = runs.filter((run) => run.arm === 'C'), zig = runs.filter((run) => run.arm === 'Zig');
console.log(`processes ${c.length} C, ${zig.length} Zig; wrong outputs ${runs.flatMap((run) => run.bad).length}`);
const all = [], groups = {}, slow = [];
for (const [id, { group }] of Object.entries(c[0].out)) {
  const mine = median(c.map((run) => run.out[id].us)), theirs = median(zig.map((run) => run.out[id].us));
  const ratio = mine / theirs;
  all.push(ratio);
  (groups[group] ??= []).push(ratio);
  if (ratio > 1.5 && mine - theirs >= 20) slow.push(id);
  console.log(`${id.padEnd(20)} ${group.padEnd(10)} C ${mine.toFixed(1).padStart(8)} us  Zig ${theirs.toFixed(1).padStart(8)} us  C/Zig ${ratio.toFixed(2)}`);
}
console.log(`all cases ${mean(all).toFixed(3)} ${verdict(mean(all) <= 1.1)}`);
for (const name of ['upload', 'pipeline', 'completion']) console.log(`${name} ${mean(groups[name]).toFixed(3)} ${verdict(mean(groups[name]) <= 1.15)}`);
console.log(`single cases over 1.5x and 20 us: ${slow.join(', ') || 'none'} ${verdict(!slow.length)}`);
const memory = median(c.map((run) => run.maxRssMb)) / median(zig.map((run) => run.maxRssMb));
console.log(`peak memory ${memory.toFixed(3)} ${verdict(memory <= 1.1)}`);
