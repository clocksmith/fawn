// The native library counts message positions in UTF-8 bytes, as webgpu.h asks.
// GPUCompilationMessage counts them in UTF-16 code units.

const NON_ASCII = /[^\0-\x7f]/;
const LAST_ONE_BYTE_POINT = 0x7f;
const LAST_TWO_BYTE_POINT = 0x7ff;
const LAST_THREE_BYTE_POINT = 0xffff;

function utf8Length(codePoint) {
  if (codePoint <= LAST_ONE_BYTE_POINT) return 1;
  if (codePoint <= LAST_TWO_BYTE_POINT) return 2;
  return codePoint <= LAST_THREE_BYTE_POINT ? 3 : 4;
}

/** The index into `code` of the character that holds byte `target` of its UTF-8 form. */
function codeUnitIndex(code, target) {
  let bytes = 0;
  let index = 0;
  while (index < code.length) {
    const point = code.codePointAt(index);
    bytes += utf8Length(point);
    if (bytes > target) break;
    index += point > LAST_THREE_BYTE_POINT ? 2 : 1;
  }
  return index;
}

function messageInCodeUnits(code, message) {
  const offset = codeUnitIndex(code, message.offset);
  const converted = {
    ...message,
    offset,
    length: codeUnitIndex(code, message.offset + message.length) - offset,
  };
  // Position 0 means "unknown", and so does line 0.
  if (message.lineNum > 0 && message.linePos > 0) {
    const lineStart = codeUnitIndex(code, message.offset - (message.linePos - 1));
    converted.linePos = offset - lineStart + 1;
  }
  return converted;
}

/** Native compilation info with every position counted in UTF-16 code units. */
export function compilationInfoInCodeUnits(code, info) {
  if (!NON_ASCII.test(code) || !Array.isArray(info?.messages)) return info;
  return { ...info, messages: info.messages.map((message) => messageInCodeUnits(code, message)) };
}
