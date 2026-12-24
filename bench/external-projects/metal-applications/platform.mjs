// What differs between operating systems: the providers' library names, how a process's
// peak memory is read, and what describes the computer.

import { execFileSync } from 'node:child_process';
import { release, version } from 'node:os';

const run = (...command) => execFileSync(command[0], command.slice(1), { encoding: 'utf8' }).trim();
const powershell = script => run('powershell', '-NoProfile', '-NonInteractive', '-Command', script);

const PLATFORMS = {
  darwin: {
    libraries: { dawn: /^dawn\.node$/, doe: /^libwebgpu_doe_c\.dylib$/, 'doe-js': /^doe-js-metal-\w+\.node$/ },
    /** The most memory macOS has charged to this process, GPU memory included. */
    peakBytes() {
      const bytes = /phys_footprint_peak: (\d+) B/.exec(run('footprint', '-p', String(process.pid), '-f', 'bytes'))?.[1];
      if (!bytes) throw new Error('footprint reported no peak');
      return Number(bytes);
    },
    describe: () => ({
      macOS: `${run('sw_vers', '-productVersion')} (${run('sw_vers', '-buildVersion')})`,
      power: run('pmset', '-g', 'batt').split('\n')[0],
    }),
  },
  win32: {
    libraries: { dawn: /^dawn\.node$/i, doe: /^webgpu_doe_c\.dll$/i, 'doe-js': /^doe-js-d3d12-\w+\.node$/i },
    /** The peak working set, and the GPU memory the process holds now: Windows keeps no peak of that. */
    peakBytes() {
      const held = powershell(`(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory -Filter "Name LIKE 'pid[_]${process.pid}[_]%'" | Measure-Object TotalCommitted -Sum).Sum`);
      if (!/^[1-9]\d*$/.test(held)) throw new Error('Windows reported no GPU memory for this process');
      return process.resourceUsage().maxRSS * 1024 + Number(held);
    },
    describe: () => ({
      windows: `${version()} (${release()})`,
      gpu: powershell('Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name), driver $($_.DriverVersion)" }'),
      power: /\((.+)\)/.exec(run('powercfg', '/getactivescheme'))?.[1],
    }),
  },
};

const platform = PLATFORMS[process.platform];
if (!platform) throw new Error(`no comparison on ${process.platform} yet`);
const { libraries, peakBytes, describe } = platform;

export { describe, libraries, peakBytes };
