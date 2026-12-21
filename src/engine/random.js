// Seeded randomness for the engine. Nothing in the engine reads the global random source or clock:
// every random choice comes from a generator whose state is part of getState()/setState().

/** 32-bit integer hash of any number of integers (stable across runs and machines). */
export function hash32(...values) {
  let h = 0x811c9dc5;
  for (const v of values) {
    let x = (v | 0) >>> 0;
    for (let i = 0; i < 4; i++) {
      h ^= x & 0xff; h = Math.imul(h, 0x01000193) >>> 0; x >>>= 8;
    }
  }
  // final avalanche (murmur3 fmix32)
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** Uniform [0, 1) from integers. */
export const hash01 = (...values) => hash32(...values) / 4294967296;

/** mulberry32 generator with a serializable state. */
export function createRandom(seed = 1) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.getState = () => state;
  next.setState = s => { state = s >>> 0; };
  return next;
}
