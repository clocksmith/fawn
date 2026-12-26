// The values that the Node WebGPU receipts record: digests, bytes, copies and errors.

import { createHash } from 'node:crypto';
import { sortedJsonValue } from './json-canonical.js';

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function sha256(value) {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/** The digest of a JSON value, the same for every order of its keys. */
function stableSha256(value) {
  return sha256(JSON.stringify(sortedJsonValue(value)));
}

function byteView(value, label) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError(`${label} must be a string, ArrayBuffer, or ArrayBuffer view.`);
}

/** A copy that JSON can hold: undefined becomes null, other odd values become text. */
function cloneReceiptValue(value) {
  if (value === undefined) return null;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(cloneReceiptValue);
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneReceiptValue(item)]));
  }
  return String(value);
}

function receiptError(code, stage, error) {
  return {
    code,
    stage,
    detail: error instanceof Error ? error.message : String(error),
  };
}

export { byteView, cloneReceiptValue, own, receiptError, sha256, stableSha256 };
