// Command recording works on a device that has no recording support of its own.
import assert from 'node:assert/strict';
import {
  capturedWebGpuCommands, enableWebGpuCommandRecording, replayWebGpuCommandRecording,
} from '../../src/browser.js';

class Buffer {}
class CommandBuffer {}
class Encoder {
  constructor(log) { this.log = log; }
  clearBuffer(...args) { this.log.push(['clearBuffer', ...args]); }
  finish() { return new CommandBuffer(); }
}
class Device {
  log = [];
  createCommandEncoder(descriptor) {
    this.log.push(['createCommandEncoder', descriptor]);
    return new Encoder(this.log);
  }
}

const buffer = new Buffer();
const device = new Device();
const record = () => {
  const encoder = device.createCommandEncoder({ label: 'frame' });
  encoder.clearBuffer(buffer, 0, 4);
  return encoder.finish();
};

assert.equal(capturedWebGpuCommands(record()), undefined, 'a device records only once it is enabled');
enableWebGpuCommandRecording(device);
enableWebGpuCommandRecording(device);
const recording = capturedWebGpuCommands(record());
assert.deepEqual(recording.commands.map(({ method, args }) => [method, ...args]), [['clearBuffer', buffer, 0, 4]],
  'enabling twice records each call once');

const other = new Device();
replayWebGpuCommandRecording(other, recording);
assert.deepEqual(other.log, [['createCommandEncoder', { label: 'frame' }], ['clearBuffer', buffer, 0, 4]]);
console.log('command recording: ok');
