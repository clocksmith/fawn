// WebIDL argument conversion for the WebGPU interfaces. Every failure is a TypeError that names the
// argument, thrown before any device-side validation. Number fast paths come first: they run per command.

const U32_MAX = 0xffffffff;
const I32_MAX = 0x7fffffff;
const I32_MIN = -0x80000000;
const U16_MAX = 0xffff;

function fail(path, message) {
  throw new TypeError(`${path}: ${message}`);
}

function enforceRange(value, path, low, high) {
  // Unary plus gives the WebIDL ToNumber result and its TypeError for BigInt and Symbol values.
  const number = +value;
  if (!Number.isFinite(number)) fail(path, 'expected a finite number');
  const integer = Math.trunc(number);
  if (integer < low || integer > high) fail(path, `${number} is outside the range [${low}, ${high}]`);
  return integer + 0; // turns -0 into 0
}

/** [EnforceRange] unsigned long */
function toU32(value, path) {
  if (typeof value === 'number' && value >>> 0 === value) return value;
  return enforceRange(value, path, 0, U32_MAX);
}

/** [EnforceRange] unsigned long long. WebIDL limits the result to the safe integers. */
function toU64(value, path) {
  if (typeof value === 'number' && value >>> 0 === value) return value;
  return enforceRange(value, path, 0, Number.MAX_SAFE_INTEGER);
}

/** [EnforceRange] long */
function toI32(value, path) {
  if (typeof value === 'number' && (value | 0) === value) return value + 0;
  return enforceRange(value, path, I32_MIN, I32_MAX);
}

/** [Clamp] unsigned short: ties round to the nearest even integer. */
function toClampedU16(value) {
  const bounded = Math.min(U16_MAX, Math.max(0, +value));
  if (Number.isNaN(bounded)) return 0;
  const floor = Math.floor(bounded);
  return bounded - floor === 0.5 ? floor + floor % 2 : Math.round(bounded);
}

function toFloat(value, path) {
  const number = Math.fround(+value);
  if (!Number.isFinite(number)) fail(path, 'expected a finite float');
  return number;
}

function toDouble(value, path) {
  const number = +value;
  if (!Number.isFinite(number)) fail(path, 'expected a finite number');
  return number;
}

/** USVString */
function toUSVString(value) {
  return typeof value === 'string' && value.isWellFormed() ? value : `${value}`.toWellFormed();
}

function toLabel(descriptor) {
  const label = descriptor.label;
  return label === undefined ? '' : toUSVString(label);
}

/** `values` is a Set of the enum's strings. */
function toEnum(value, values, path) {
  const string = typeof value === 'string' ? value : `${value}`;
  if (!values.has(string)) fail(path, `"${string}" is not a valid value`);
  return string;
}

const EMPTY_DICTIONARY = Object.freeze({});

/** Undefined and null convert to an empty dictionary; any object is accepted as one. */
function toDictionary(value, path) {
  if (value === undefined || value === null) return EMPTY_DICTIONARY;
  if (typeof value !== 'object' && typeof value !== 'function') fail(path, 'expected an object');
  return value;
}

function required(value, path) {
  if (value === undefined) fail(path, 'is required');
  return value;
}

function isIterable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') &&
    typeof value[Symbol.iterator] === 'function';
}

/** sequence<T>: copies the iterable, converting each item with `convert(item, path)`. */
function toSequence(value, path, convert) {
  if (!isIterable(value)) fail(path, 'expected an iterable');
  const items = [];
  for (const item of value) items.push(convert ? convert(item, `${path}[${items.length}]`) : item);
  return items;
}

/** record<USVString, T>: own enumerable string keys, into an object without a prototype. */
function toRecord(value, path, convert) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) fail(path, 'expected a record');
  const record = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (!Object.prototype.propertyIsEnumerable.call(value, key)) continue;
    if (typeof key === 'symbol') fail(path, 'keys must be strings');
    record[toUSVString(key)] = convert(value[key], `${path}.${key}`);
  }
  return record;
}

const NO_ORIGIN = Object.freeze([0, 0, 0]);

/** GPUExtent3D to [width, height, depthOrArrayLayers]. A wrong sequence length is a TypeError. */
function toExtent3D(value, path) {
  if (isIterable(value)) {
    const items = toSequence(value, path, toU32);
    if (items.length < 1 || items.length > 3) fail(path, 'expected one to three numbers');
    return [items[0], items[1] ?? 1, items[2] ?? 1];
  }
  const extent = toDictionary(value, path);
  const { depthOrArrayLayers = 1, height = 1, width } = extent;
  return [toU32(required(width, `${path}.width`), `${path}.width`), toU32(height, `${path}.height`),
    toU32(depthOrArrayLayers, `${path}.depthOrArrayLayers`)];
}

/** GPUOrigin3D to [x, y, z]. */
function toOrigin3D(value, path) {
  if (value === undefined) return NO_ORIGIN;
  if (isIterable(value)) {
    const items = toSequence(value, path, toU32);
    if (items.length > 3) fail(path, 'expected at most three numbers');
    return [items[0] ?? 0, items[1] ?? 0, items[2] ?? 0];
  }
  const { x = 0, y = 0, z = 0 } = toDictionary(value, path);
  return [toU32(x, `${path}.x`), toU32(y, `${path}.y`), toU32(z, `${path}.z`)];
}

/** GPUColor to [r, g, b, a]. */
function toColor(value, path) {
  if (isIterable(value)) {
    const items = toSequence(value, path, toDouble);
    if (items.length !== 4) fail(path, 'expected four numbers');
    return items;
  }
  const color = toDictionary(value, path);
  return ['r', 'g', 'b', 'a'].map(key => toDouble(required(color[key], `${path}.${key}`), `${path}.${key}`));
}

/** The bytes behind a BufferSource and its element size, or a TypeError. */
function toBytes(data, path) {
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && data instanceof SharedArrayBuffer)) {
    return new Uint8Array(data);
  }
  return fail(path, 'expected an ArrayBuffer or a view of one');
}

function requireArguments(count, needed, method) {
  if (count < needed) throw new TypeError(`${method}: expected ${needed} argument${needed === 1 ? '' : 's'}, got ${count}`);
}

export {
  fail as failConversion, isIterable, requireArguments, required, toBytes, toClampedU16, toColor, toDictionary, toDouble,
  toEnum, toExtent3D, toFloat, toI32, toLabel, toOrigin3D, toRecord, toSequence, toU32, toU64, toUSVString,
};
