// Deferred compute records and the one-use command-buffer submission lifecycle.
import { failValidation } from './resource-lifecycle.js';

function recordDeferredComputeDispatch(commands, pipeline, bindGroups, descriptor, x, y, z) {
  if (descriptor !== undefined || bindGroups.length > 1) {
    const command = { t: 0, p: pipeline, bg: bindGroups.slice(), x, y, z };
    if (descriptor !== undefined) {
      command.d = descriptor;
    }
    commands.push(command);
    return;
  }
  const bindGroup = bindGroups[0];
  commands.push(bindGroup == null
    ? { t: 0, p: pipeline, x, y, z }
    : { t: 0, p: pipeline, b: bindGroup, x, y, z });
}

function takeDeferredCommands(encoder) {
  const commands = encoder._commands;
  encoder._commands = [];
  return commands;
}

// Preserve recording order when reporting the first deferred validation failure.
function deferredValidationCommand(commands) {
  for (const command of commands) {
    if (command?.t === 99) return command;
  }
  return undefined;
}

function deferredDispatchBoundSlots(command) {
  if (command.b) return 1;
  const groups = command.bg;
  let mask = 0;
  for (let index = 0; groups !== undefined && index < groups.length; index += 1) {
    if (groups[index]) mask |= 1 << index;
  }
  return mask;
}

// A group bound by one dispatch would survive into a later dispatch whose
// recorded pass left that group unbound.
function deferredDispatchesShareBoundSlots(commands) {
  let mask = null;
  for (const command of commands) {
    if (command.t !== 0) continue;
    const slots = deferredDispatchBoundSlots(command);
    if (mask !== null && slots !== mask) return false;
    mask = slots;
  }
  return true;
}

function flattenDeferredCommands(commandBuffers) {
  let commandCount = 0;
  for (const commandBuffer of commandBuffers) {
    commandCount += commandBuffer._commands.length;
  }
  const commands = new Array(commandCount);
  let commandIndex = 0;
  for (const commandBuffer of commandBuffers) {
    for (const command of commandBuffer._commands) {
      commands[commandIndex] = command;
      commandIndex += 1;
    }
  }
  return commands;
}

function assertCommandBufferNotSubmitted(commandBuffer, index) {
  if (commandBuffer?._submitted) {
    failValidation('GPUQueue.submit', `commandBuffers[${index}] was already submitted`);
  }
}

function consumeSubmittedCommandBuffers(commandBuffers) {
  for (const commandBuffer of commandBuffers) {
    if (!commandBuffer || typeof commandBuffer !== 'object') continue;
    commandBuffer._submitted = true;
    commandBuffer.destroy?.();
  }
}

export {
  assertCommandBufferNotSubmitted,
  consumeSubmittedCommandBuffers,
  deferredDispatchBoundSlots,
  deferredDispatchesShareBoundSlots,
  deferredValidationCommand,
  flattenDeferredCommands,
  recordDeferredComputeDispatch,
  takeDeferredCommands,
};
