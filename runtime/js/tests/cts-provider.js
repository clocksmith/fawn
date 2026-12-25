// Entry point for the upstream CTS --gpu-provider option in its isolated test process.
import * as constants from '../gpu-constants.js';
import { createGPU, interfaces } from '../provider.js';

process.env.DOE_SHADER_CACHE_DIR ??= ''; // tests do not fill the user's own shader cache

/** The value of a `name=value` provider flag, or undefined. */
const flagValue = (flags, name) => flags.find(flag => flag.startsWith(`${name}=`))?.slice(name.length + 1);

export function create(flags) {
  const options = { backend: flagValue(flags, 'backend') ?? 'vulkan', adapterType: flagValue(flags, 'adapterType') };
  Object.assign(globalThis, constants, interfaces);
  return createGPU(options);
}
