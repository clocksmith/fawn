// A growing list of 32-bit words. Drivers record native calls in it, and the addon replays them in one call.
const INITIAL_WORDS = 4096;
const TWO_32 = 2 ** 32;
const floatValue = new Float32Array(1), floatBits = new Uint32Array(floatValue.buffer);
const doubleValue = new Float64Array(1), doubleBits = new Uint32Array(doubleValue.buffer);

class WordStream {
  constructor() {
    this.words = new Uint32Array(INITIAL_WORDS);
    this.length = 0;
  }

  /** Make room for `count` more words. Every method below reserves before it writes. */
  reserve(count) {
    if (this.length + count <= this.words.length) return;
    const larger = new Uint32Array(Math.max(this.words.length * 2, this.length + count));
    larger.set(this.words.subarray(0, this.length));
    this.words = larger;
  }

  /** Where recording is, for `restore` when what follows must be dropped. */
  mark() { return { length: this.length }; }
  restore({ length }) { this.length = length; }

  /** Take over everything another stream recorded, and empty it. */
  append(other) {
    this.reserve(other.length);
    this.words.set(other.words.subarray(0, other.length), this.length);
    this.length += other.length;
    other.length = 0;
  }

  wide(value) {
    this.words[this.length++] = value % TWO_32;
    this.words[this.length++] = value / TWO_32;
  }

  one(op, word) {
    this.reserve(2);
    this.words[this.length++] = op;
    this.words[this.length++] = word;
  }

  /** Any record given as whole words. For state changes, not for hot paths. */
  record(...words) {
    this.reserve(words.length);
    for (const word of words) this.words[this.length++] = word;
  }

  float(value) {
    floatValue[0] = value;
    this.words[this.length++] = floatBits[0];
  }

  double(value) {
    doubleValue[0] = value;
    this.words[this.length++] = doubleBits[0];
    this.words[this.length++] = doubleBits[1];
  }

  floats(op, ...values) {
    this.reserve(1 + values.length);
    this.words[this.length++] = op;
    for (const value of values) this.float(value);
  }

  size(x, y, z) {
    this.words[this.length++] = x;
    this.words[this.length++] = y;
    this.words[this.length++] = z;
  }
}

export { TWO_32, WordStream };
