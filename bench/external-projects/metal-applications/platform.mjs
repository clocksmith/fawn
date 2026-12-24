// What differs between operating systems: the providers' library names, how a process's
// peak memory is read, and what describes the computer.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { release, version } from 'node:os';

const run = (...command) => execFileSync(command[0], command.slice(1), { encoding: 'utf8' }).trim();
const powershell = script => run('powershell', '-NoProfile', '-NonInteractive', '-Command', script);

/** The bytes of GPU memory this process holds, as its Linux GPU driver counts them. */
function linuxGpuBytes() {
  const held = new Map();
  for (const descriptor of readdirSync('/proc/self/fdinfo')) {
    let text;
    try {
      text = readFileSync(`/proc/self/fdinfo/${descriptor}`, 'utf8');
    } catch {
      continue; // Closed since the folder was read.
    }
    const client = /^drm-client-id:\s*(\d+)/m.exec(text)?.[1];
    if (!client) continue;
    const sum = key => [...text.matchAll(new RegExp(`^drm-${key}-[^:]+:\\s*(\\d+)(?: ([KM])iB)?`, 'gm'))]
      .reduce((bytes, [, count, unit]) => bytes + count * ({ K: 2 ** 10, M: 2 ** 20 }[unit] ?? 1), 0);
    // Several descriptors can name one client. Older amdgpu drivers call the resident memory `memory`.
    held.set(`${/^drm-pdev:.*/m.exec(text)?.[0]} ${client}`, sum('resident') || sum('memory'));
  }
  return [...held.values()].reduce((a, b) => a + b, 0);
}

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
  linux: {
    libraries: { dawn: /^dawn\.node$/, doe: /^libwebgpu_doe_c\.so$/, 'doe-js': /^doe-js-vulkan-\w+\.node$/ },
    /**
     * The peak resident set, and the GPU memory the process holds now: Linux keeps no peak of that.
     * Not `maxRSS`, which can be that of the parent process. The resident set leaves out mapped GPU memory.
     */
    peakBytes() {
      const held = linuxGpuBytes();
      if (!held) throw new Error('the GPU driver reported no memory for this process');
      return Number(/^VmHWM:\s*(\d+) kB/m.exec(readFileSync('/proc/self/status', 'utf8'))[1]) * 1024 + held;
    },
    describe() {
      const vulkan = run('vulkaninfo', '--summary'), all = name => [...vulkan.matchAll(new RegExp(`^\\s*${name}\\s*= (.*)$`, 'gm'))].map(match => match[1]);
      const drivers = all('driverInfo'), policy = '/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor';
      return {
        linux: `${/^PRETTY_NAME="?([^"\n]*)/m.exec(readFileSync('/etc/os-release', 'utf8'))?.[1]} (${release()})`,
        gpu: all('deviceName').map((name, i) => `${name}, driver ${drivers[i]}`).join('; '),
        power: existsSync(policy) ? readFileSync(policy, 'utf8').trim() : undefined,
      };
    },
  },
};

const platform = PLATFORMS[process.platform];
if (!platform) throw new Error(`no comparison on ${process.platform} yet`);
const { libraries, peakBytes, describe } = platform;

export { describe, libraries, peakBytes };
