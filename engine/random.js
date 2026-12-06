export function parseSeed(value) {
  const seed = Number(value);
  return value != null && String(value).trim() && Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff
    ? seed : 1;
}

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let bits = state ^ (state >>> 15);
    bits = Math.imul(bits, state | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
  };
}
