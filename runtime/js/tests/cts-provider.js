// Entry point for the upstream CTS --gpu-provider option in its isolated test process.
import * as constants from '../gpu-constants.js';
import { createHostGPU, hostInterfaces, resolveHost } from '../provider.js';

/** The value of a `name=value` provider flag, or undefined. */
const flagValue = (flags, name) => flags.find(flag => flag.startsWith(`${name}=`))?.slice(name.length + 1);

export function create(flags) {
  const options = { backend: flagValue(flags, 'backend') ?? 'vulkan', adapterType: flagValue(flags, 'adapterType') };
  Object.assign(globalThis, constants, hostInterfaces(resolveHost(options)));
  return createHostGPU(options);
}
