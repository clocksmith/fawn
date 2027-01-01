// The driver contract without a driver: what the checks accept, how commands decode, and that DRIVER.md names
// everything the module does.
//   node --test driver-contract.test.js
import assert from 'node:assert/strict';
import { readDocument } from '../../scripts/document-view.mjs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  COMMAND, COMMAND_TABLE, DRIVER_ERROR, DRIVER_METHODS, DRIVER_TRAITS, OPTIONAL_DRIVER_METHODS, checkAdapter,
  checkDriver, commandLength, describeCommands,
} from './driver-contract.js';

const RECORDING = ['recordCommands', 'submitRecording', 'releaseRecording'];
const TRAIT_VALUES = { number: 1, boolean: true };
const nothing = () => {};

/** The smallest object that passes as a driver. */
function minimalDriver() {
  const traits = Object.entries(DRIVER_TRAITS).map(([name, type]) => [name, TRAIT_VALUES[type]]);
  return {
    name: 'test', traits: Object.fromEntries(traits),
    ...Object.fromEntries(DRIVER_METHODS.map(method => [method, nothing])),
  };
}

test('a driver needs every method and trait', () => {
  assert.doesNotThrow(() => checkDriver(minimalDriver()));
  for (const method of DRIVER_METHODS) {
    assert.throws(() => checkDriver({ ...minimalDriver(), [method]: undefined }), new RegExp(`driver\\.${method}`));
  }
  for (const trait of Object.keys(DRIVER_TRAITS)) {
    const traits = { ...minimalDriver().traits, [trait]: 'text' };
    assert.throws(() => checkDriver({ ...minimalDriver(), traits }), new RegExp(`traits\\.${trait}`));
  }
  for (const value of [null, undefined, 1]) assert.throws(() => checkDriver(value), TypeError);
});

test('optional methods must be functions, and recording comes complete', () => {
  for (const method of OPTIONAL_DRIVER_METHODS) {
    assert.throws(() => checkDriver({ ...minimalDriver(), [method]: 1 }), TypeError);
  }
  const recording = Object.fromEntries(RECORDING.map(method => [method, nothing]));
  assert.doesNotThrow(() => checkDriver({ ...minimalDriver(), ...recording }));
  for (const method of RECORDING) {
    assert.throws(() => checkDriver({ ...minimalDriver(), ...recording, [method]: undefined }), /all three/);
  }
});

test('an adapter needs its description, features, limits and both methods', () => {
  const adapter = { info: {}, features: [], limits: {}, openDevice: nothing, close: nothing };
  assert.equal(checkAdapter(adapter), adapter);
  for (const name of Object.keys(adapter)) {
    assert.throws(() => checkAdapter({ ...adapter, [name]: undefined }), new RegExp(`adapter\\.${name}`));
  }
});

test('commands decode to their operands, with dynamic offsets behind SET_BIND_GROUP', () => {
  const buffer = {};
  const group = {};
  const commands = [
    COMMAND.CLEAR_BUFFER, buffer, 4, 8,
    COMMAND.SET_BIND_GROUP, 1, group, 2, 256, 512,
    COMMAND.SET_BIND_GROUP, 0, group, 0,
    COMMAND.DISPATCH, 1, 2, 3,
  ];
  assert.deepEqual(describeCommands(commands), [
    { name: 'CLEAR_BUFFER', buffer, offset: 4, size: 8 },
    { name: 'SET_BIND_GROUP', index: 1, bindGroup: group, offsetCount: 2, offsets: [256, 512] },
    { name: 'SET_BIND_GROUP', index: 0, bindGroup: group, offsetCount: 0, offsets: [] },
    { name: 'DISPATCH', x: 1, y: 2, z: 3 },
  ]);
  for (const opcode of [0, COMMAND_TABLE.length + 1, undefined]) {
    assert.throws(() => commandLength([opcode], 0), { code: DRIVER_ERROR.INTERNAL });
  }
});

test('DRIVER.md names every command, method, trait and error code', () => {
  const text = readDocument(fileURLToPath(new URL('./DRIVER.md', import.meta.url)));
  const names = [
    ...COMMAND_TABLE.map(([name]) => name), ...DRIVER_METHODS, ...OPTIONAL_DRIVER_METHODS,
    ...Object.keys(DRIVER_TRAITS), ...Object.keys(DRIVER_ERROR),
  ];
  assert.deepEqual(names.filter(name => !new RegExp(`\\b${name}\\b`).test(text)), []);
});
