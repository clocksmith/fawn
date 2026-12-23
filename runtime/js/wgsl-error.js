// Source diagnostics. Line breaks follow the WGSL blankspace definition.
const INVALID = 'DOE_JS_WGSL_INVALID';
const UNSUPPORTED = 'DOE_JS_WGSL_UNSUPPORTED';
const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g;

function sourcePosition(source, offset) {
  LINE_BREAK.lastIndex = 0;
  let line = 1;
  let start = 0;
  for (;;) {
    const match = LINE_BREAK.exec(source);
    if (!match || match.index + match[0].length > offset) break;
    line++;
    start = match.index + match[0].length;
  }
  return { line, column: offset - start + 1 };
}

class WGSLError extends Error {
  constructor(source, offset, message, code = INVALID) {
    const { line, column } = sourcePosition(source, offset);
    super(`WGSL ${line}:${column}: ${message}`);
    this.name = 'WGSLError';
    this.code = code;
    this.offset = offset;
    this.line = line;
    this.column = column;
  }
}

export { INVALID, UNSUPPORTED, WGSLError, sourcePosition };
