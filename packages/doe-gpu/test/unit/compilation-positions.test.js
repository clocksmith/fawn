import assert from 'node:assert/strict';
import { compilationInfoInCodeUnits } from '../../src/vendor/webgpu/shared/compilation-positions.js';

/** The message a UTF-8 counting compiler gives for the first `found` in `code`. */
function nativeMessage(code, found) {
  const before = code.slice(0, code.indexOf(found));
  const lines = before.split('\n');
  return {
    message: 'unexpected token',
    type: 'error',
    lineNum: lines.length,
    linePos: Buffer.byteLength(lines.at(-1)) + 1,
    offset: Buffer.byteLength(before),
    length: Buffer.byteLength(found),
  };
}

const cases = [
  { name: 'ASCII', code: 'fn main() { ? }', found: '?' },
  { name: 'two-byte characters', code: '/* éé */ ?', found: '?' },
  { name: 'three-byte characters', code: '/* 漢字 */ ?', found: '?' },
  { name: 'surrogate pairs', code: '/*🐈🐈🐈🐈🐈🐈🐈*/?', found: '?' },
  { name: 'an earlier line', code: '// 🐈é漢\n/* é */ ?\n', found: '?' },
  { name: 'a span that is not ASCII', code: 'const é = 漢🐈;', found: '漢🐈' },
  { name: 'the end of the source', code: '/* 🐈 */ fn', found: 'fn' },
];
for (const { name, code, found } of cases) {
  const offset = code.indexOf(found);
  const [message] = compilationInfoInCodeUnits(code, { messages: [nativeMessage(code, found)] }).messages;
  assert.deepEqual(
    { offset: message.offset, length: message.length, linePos: message.linePos },
    { offset, length: found.length, linePos: offset - code.lastIndexOf('\n', offset) },
    name,
  );
}

const unknown = { message: 'too large', type: 'error', lineNum: 0, linePos: 0, offset: 0, length: 0 };
assert.deepEqual(compilationInfoInCodeUnits('// é', { messages: [unknown] }).messages, [unknown]);
