// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// XXH3 128-bit hash (seed 0, default secret): the function rmw_zenoh hashes a liveliness key
// expression with to derive an entity's GID (rmw_zenoh_cpp/src/detail/simplified_xxhash3.cpp).
// Arithmetic is on bigint masked to 64 bits; it runs once per entity, not per message.

const M64 = 0xffffffffffffffffn;
const M32 = 0xffffffffn;
const P32_1 = 0x9e3779b1n;
const P32_2 = 0x85ebca77n;
const P32_3 = 0xc2b2ae3dn;
const P64_1 = 0x9e3779b185ebca87n;
const P64_2 = 0xc2b2ae3d27d4eb4fn;
const P64_3 = 0x165667b19e3779f9n;
const P64_4 = 0x85ebca77c2b2ae63n;
const P64_5 = 0x27d4eb2f165667c5n;
const PRIME_MX1 = 0x165667919e3779f9n;
const PRIME_MX2 = 0x9fb21c651e98df25n;

const SECRET = Uint8Array.from(
  `b8fe6c3923a44bbe7c01812cf721ad1cded46de9839097db7240a4a4b7b3671fcb79e64eccc0e578825ad07dccff7221b8084674f743248ee03590e6813a264c3c2852bb91c300cb88d0658b1b532ea371644897a20df94e3819ef46a9deacd8a8fa763fe39c343ff9dcbbc7c70b4f1d8a51e04bcdb45931c89f7ec9d9787364eac5ac8334d3ebc3c581a0fffa1363eb170ddd51b7f0da49d316552629d4689e2b16be587d47a1fc8ff8b8d17ad031ce45cb3a8f95160428afd7fbcabb4b407e`
    .match(/../g)!
    .map((h) => parseInt(h, 16)),
);
const SECRET_SIZE = SECRET.length;
const STRIPE_LEN = 64;
const SECRET_CONSUME_RATE = 8;
const MIDSIZE_STARTOFFSET = 3;
const MIDSIZE_LASTOFFSET = 17;
const SECRET_SIZE_MIN = 136;

const mul = (a: bigint, b: bigint): bigint => (a * b) & M64;
const add = (a: bigint, b: bigint): bigint => (a + b) & M64;
const rd64 = (b: Uint8Array, at: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(at, true);
const rd32 = (b: Uint8Array, at: number): bigint => BigInt(new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true));
const xorshift = (v: bigint, s: bigint): bigint => v ^ (v >> s);

function avalanche(h: bigint): bigint {
  h = xorshift(h, 37n);
  h = mul(h, PRIME_MX1);
  return xorshift(h, 32n);
}

function avalanche64(h: bigint): bigint {
  h ^= h >> 33n;
  h = mul(h, P64_2);
  h ^= h >> 29n;
  h = mul(h, P64_3);
  return h ^ (h >> 32n);
}

/** The 128-bit product split into [low64, high64]. */
function mult64to128(a: bigint, b: bigint): [bigint, bigint] {
  const p = a * b;
  return [p & M64, p >> 64n];
}

const fold64 = (a: bigint, b: bigint): bigint => {
  const [lo, hi] = mult64to128(a, b);
  return lo ^ hi;
};

function swap64(x: bigint): bigint {
  let r = 0n;
  for (let i = 0n; i < 8n; i++) r |= ((x >> (8n * i)) & 0xffn) << (8n * (7n - i));
  return r;
}

function swap32(x: number): number {
  return (((x << 24) & 0xff000000) | ((x << 8) & 0x00ff0000) | ((x >>> 8) & 0x0000ff00) | (x >>> 24)) >>> 0;
}

const rotl32 = (x: number, r: number): number => ((x << r) | (x >>> (32 - r))) >>> 0;

type Hash128 = [bigint, bigint];

function len9to16(input: Uint8Array, len: number): Hash128 {
  const bitflipl = rd64(SECRET, 32) ^ rd64(SECRET, 40);
  const bitfliph = rd64(SECRET, 48) ^ rd64(SECRET, 56);
  const inputLo = rd64(input, 0);
  let inputHi = rd64(input, len - 8);
  let [lo, hi] = mult64to128(inputLo ^ inputHi ^ bitflipl, P64_1);
  lo = add(lo, BigInt(len - 1) << 54n);
  inputHi ^= bitfliph;
  hi = add(hi, add(inputHi, mul(inputHi & M32, P32_2 - 1n)));
  lo ^= swap64(hi);
  let [hlo, hhi] = mult64to128(lo, P64_2);
  hhi = add(hhi, mul(hi, P64_2));
  hlo = avalanche(hlo);
  hhi = avalanche(hhi);
  return [hlo, hhi];
}

function len4to8(input: Uint8Array, len: number): Hash128 {
  const inputLo = rd32(input, 0);
  const inputHi = rd32(input, len - 4);
  const input64 = inputLo + (inputHi << 32n);
  const bitflip = rd64(SECRET, 16) ^ rd64(SECRET, 24);
  const keyed = input64 ^ bitflip;
  let [lo, hi] = mult64to128(keyed, add(P64_1, BigInt(len) << 2n));
  hi = add(hi, (lo << 1n) & M64);
  lo ^= hi >> 3n;
  lo = xorshift(lo, 35n);
  lo = mul(lo, PRIME_MX2);
  lo = xorshift(lo, 28n);
  hi = avalanche(hi);
  return [lo, hi];
}

function len1to3(input: Uint8Array, len: number): Hash128 {
  const c1 = input[0] as number;
  const c2 = input[len >> 1] as number;
  const c3 = input[len - 1] as number;
  const combinedl = (((c1 << 16) | (c2 << 24) | c3 | (len << 8)) >>> 0);
  const combinedh = rotl32(swap32(combinedl), 13);
  const bitflipl = rd32(SECRET, 0) ^ rd32(SECRET, 4);
  const bitfliph = rd32(SECRET, 8) ^ rd32(SECRET, 12);
  return [avalanche64(BigInt(combinedl) ^ bitflipl), avalanche64(BigInt(combinedh) ^ bitfliph)];
}

function len0to16(input: Uint8Array, len: number): Hash128 {
  if (len > 8) return len9to16(input, len);
  if (len >= 4) return len4to8(input, len);
  if (len > 0) return len1to3(input, len);
  const bitflipl = rd64(SECRET, 64) ^ rd64(SECRET, 72);
  const bitfliph = rd64(SECRET, 80) ^ rd64(SECRET, 88);
  return [avalanche64(bitflipl), avalanche64(bitfliph)];
}

function mix16B(input: Uint8Array, at: number, secretAt: number): bigint {
  return fold64(rd64(input, at) ^ rd64(SECRET, secretAt), rd64(input, at + 8) ^ rd64(SECRET, secretAt + 8));
}

function mix32B(acc: Hash128, input: Uint8Array, at1: number, at2: number, secretAt: number): Hash128 {
  let [lo, hi] = acc;
  lo = add(lo, mix16B(input, at1, secretAt));
  lo ^= add(rd64(input, at2), rd64(input, at2 + 8));
  hi = add(hi, mix16B(input, at2, secretAt + 16));
  hi ^= add(rd64(input, at1), rd64(input, at1 + 8));
  return [lo, hi];
}

function finishMid(acc: Hash128, len: number): Hash128 {
  const [lo, hi] = acc;
  const n = BigInt(len);
  const h = add(lo, hi);
  const h2 = add(add(mul(lo, P64_1), mul(hi, P64_4)), mul(n, P64_2));
  return [avalanche(h), (0n - avalanche(h2)) & M64];
}

function len17to128(input: Uint8Array, len: number): Hash128 {
  let acc: Hash128 = [mul(BigInt(len), P64_1), 0n];
  if (len > 32) {
    if (len > 64) {
      if (len > 96) acc = mix32B(acc, input, 48, len - 64, 96);
      acc = mix32B(acc, input, 32, len - 48, 64);
    }
    acc = mix32B(acc, input, 16, len - 32, 32);
  }
  acc = mix32B(acc, input, 0, len - 16, 0);
  return finishMid(acc, len);
}

function len129to240(input: Uint8Array, len: number): Hash128 {
  let acc: Hash128 = [mul(BigInt(len), P64_1), 0n];
  for (let i = 32; i < 160; i += 32) acc = mix32B(acc, input, i - 32, i - 16, i - 32);
  acc = [avalanche(acc[0]), avalanche(acc[1])];
  for (let i = 160; i <= len; i += 32) acc = mix32B(acc, input, i - 32, i - 16, MIDSIZE_STARTOFFSET + i - 160);
  acc = mix32B(acc, input, len - 16, len - 32, SECRET_SIZE_MIN - MIDSIZE_LASTOFFSET - 16);
  return finishMid(acc, len);
}

function accumulate512(acc: bigint[], input: Uint8Array, at: number, secretAt: number): void {
  for (let lane = 0; lane < 8; lane++) {
    const dataVal = rd64(input, at + lane * 8);
    const dataKey = dataVal ^ rd64(SECRET, secretAt + lane * 8);
    acc[lane ^ 1] = add(acc[lane ^ 1] as bigint, dataVal);
    acc[lane] = add(acc[lane] as bigint, (dataKey & M32) * (dataKey >> 32n));
  }
}

function accumulate(acc: bigint[], input: Uint8Array, at: number, nbStripes: number): void {
  for (let n = 0; n < nbStripes; n++) accumulate512(acc, input, at + n * STRIPE_LEN, n * SECRET_CONSUME_RATE);
}

function scramble(acc: bigint[]): void {
  for (let lane = 0; lane < 8; lane++) {
    let a = acc[lane] as bigint;
    a = xorshift(a, 47n);
    a ^= rd64(SECRET, SECRET_SIZE - STRIPE_LEN + lane * 8);
    acc[lane] = mul(a, P32_1);
  }
}

function mergeAccs(acc: bigint[], secretAt: number, start: bigint): bigint {
  let r = start;
  for (let i = 0; i < 4; i++) {
    r = add(r, fold64((acc[2 * i] as bigint) ^ rd64(SECRET, secretAt + 16 * i), (acc[2 * i + 1] as bigint) ^ rd64(SECRET, secretAt + 16 * i + 8)));
  }
  return avalanche(r);
}

function hashLong(input: Uint8Array, len: number): Hash128 {
  const acc = [P32_3, P64_1, P64_2, P64_3, P64_4, P32_2, P64_5, P32_1];
  const nbStripesPerBlock = (SECRET_SIZE - STRIPE_LEN) / SECRET_CONSUME_RATE;
  const blockLen = STRIPE_LEN * nbStripesPerBlock;
  const nbBlocks = Math.floor((len - 1) / blockLen);
  for (let n = 0; n < nbBlocks; n++) {
    accumulate(acc, input, n * blockLen, nbStripesPerBlock);
    scramble(acc);
  }
  const nbStripes = Math.floor((len - 1 - blockLen * nbBlocks) / STRIPE_LEN);
  accumulate(acc, input, nbBlocks * blockLen, nbStripes);
  accumulate512(acc, input, len - STRIPE_LEN, SECRET_SIZE - STRIPE_LEN - 7);
  const n = BigInt(len);
  return [mergeAccs(acc, 11, mul(n, P64_1)), mergeAccs(acc, SECRET_SIZE - 64 - 11, ~mul(n, P64_2) & M64)];
}

/** XXH3 128-bit hash of `data`: [low64, high64]. */
export function xxh3_128(data: Uint8Array): [bigint, bigint] {
  const len = data.length;
  if (len <= 16) return len0to16(data, len);
  if (len <= 128) return len17to128(data, len);
  if (len <= 240) return len129to240(data, len);
  return hashLong(data, len);
}

/** The 16-byte GID rmw_zenoh derives from a liveliness key expression: low 64 bits, then high 64 bits, little-endian. */
export function gidOf(keyexpr: string): Uint8Array {
  const [lo, hi] = xxh3_128(new TextEncoder().encode(keyexpr));
  const out = new Uint8Array(16);
  const dv = new DataView(out.buffer);
  dv.setBigUint64(0, lo, true);
  dv.setBigUint64(8, hi, true);
  return out;
}
