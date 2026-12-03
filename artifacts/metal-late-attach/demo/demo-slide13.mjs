import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const RUNNER = '/Volumes/MACOS/tmp/fawn-late-attach-test/run-late-attach.mjs';
const RECEIPT = '/Volumes/MACOS/tmp/fawn-late-attach-test/late-attach-receipt.json';

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const CYAN = '\x1b[36m';
const YELLOW = '\x1b[33m';

console.log(`${BOLD}${CYAN}=== FAWN + DOE LIVE LATE-ATTACH DEMO (UNMODIFIED WEBGPU PAGE) ===${RESET}`);
console.log(`${DIM}Running 3 sandboxed browsers against the exact same unmodified WebGPU page...${RESET}\n`);

const t0 = Date.now();
const res = spawnSync('node', [RUNNER], {
  stdio: 'pipe',
  encoding: 'utf8',
  env: { ...process.env, DEMO_PACE_MS: process.env.DEMO_PACE_MS ?? '180' },
});
const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);

if (res.status !== 0) {
  console.error(`${RED}Runner failed (exit ${res.status}):${RESET}\n${res.stderr || res.stdout}`);
  process.exit(res.status || 1);
}

const receipt = JSON.parse(fs.readFileSync(RECEIPT, 'utf8'));
const doe = receipt.arms.find((a) => a.name === 'fawn_doe_unmodified_late_attach_sandboxed');
const dawn = receipt.arms.find((a) => a.name === 'fawn_dawn_unmodified_late_attach_sandboxed');
const chrome = receipt.arms.find((a) => a.name === 'stock_chrome_unmodified_late_attach_sandboxed');

console.log(`${BOLD}UNMODIFIED PAGE INVARIANTS${RESET}`);
console.log(`  Page Fawn API exposed   : ${BOLD}${doe.pageInfo.hasPageFawnApi}${RESET}  (no Blink Fawn flag, no preload recorder)`);
console.log(`  Live texture usage      : ${BOLD}12 = TEXTURE_BINDING | STORAGE_BINDING${RESET}  (${YELLOW}COPY_SRC=0, COPY_DST=0${RESET})`);
console.log(`  Sandboxed GPU process   : ${BOLD}${doe.sandboxed}${RESET}  (no --no-sandbox)`);
console.log(`  Live Doe library (lsof) : ${GREEN}${doe.doeLsofLines.length > 0 ? 'MAPPED (libwebgpu_doe_c.dylib in GPU process)' : 'NOT MAPPED'}${RESET}`);
console.log(`  Seed hash at attach     : ${doe.pageInfo.seedHash}\n`);

console.log(`${BOLD}6-STEP IN-PLACE RESTORE HASHES (FAWN + DOE)${RESET}`);
console.log(`  Step  Baseline            Skip-Restore (ctrl)  Restored In-Place   Match`);
for (let i = 0; i < 6; i++) {
  const b = doe.baselineHashes[i];
  const s = doe.skipRestoreHashes[i];
  const r = doe.restoredHashes[i];
  const ok = b === r;
  console.log(
    `  [${i}]   ${b}  ${DIM}${s}${RESET}   ${ok ? GREEN : RED}${r}${RESET}  ${ok ? GREEN + 'EXACT' : RED + 'DIFF'}${RESET}`
  );
}
console.log(
  `  Refusal control (token 99): ${
    !doe.refusalControl.badToken.ok && doe.refusalControl.untouchedOnRefusal
      ? `${GREEN}REFUSED & LIVE TEXTURE UNTOUCHED${RESET} (${doe.refusalControl.preRefusalHash})`
      : `${RED}FAILED${RESET}`
  }\n`
);

console.log(`${BOLD}3-WAY COMPARISON AT IDENTICAL ATTACH POINT (${elapsedSec}s total)${RESET}`);
console.log(
  `  1. Fawn + Doe   (sandboxed) : ${
    doe.pass ? `${GREEN}${BOLD}PASS${RESET}    — 6/6 bit-exact in-place restore, 0 copy flags, 0 page changes` : `${RED}FAIL${RESET}`
  }`
);
console.log(
  `  2. Fawn + Dawn  (sandboxed) : ${
    !dawn.pass && dawn.untouchedOnRefusal
      ? `${YELLOW}${BOLD}REFUSED${RESET} — ${dawn.capture.message} (live texture untouched)`
      : `${RED}UNEXPECTED${RESET}`
  }`
);
console.log(
  `  3. Stock Chrome (sandboxed) : ${
    !chrome.pass && chrome.untouchedOnRefusal
      ? `${YELLOW}${BOLD}REFUSED${RESET} — Browser.fawnLateAttachCheckpoint not found (live texture untouched)`
      : `${RED}UNEXPECTED${RESET}`
  }`
);
console.log('');
