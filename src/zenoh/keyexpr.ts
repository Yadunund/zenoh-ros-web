// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Key-expression matching for routing received samples: does a (possibly wildcarded) pattern
// include a concrete key? Supported: `*` (one chunk), `**` (zero or more chunks) and `$*` inside a
// chunk (any run of characters), as in Zenoh's canonical key expressions.

function chunkMatches(pattern: string, chunk: string): boolean {
  if (pattern === "*") return chunk.length > 0;
  if (!pattern.includes("$*")) return pattern === chunk;
  const parts = pattern.split("$*");
  let pos = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    if (i === 0) {
      if (!chunk.startsWith(part)) return false;
      pos = part.length;
    } else if (i === parts.length - 1) {
      return chunk.length - pos >= part.length && chunk.endsWith(part);
    } else {
      const at = chunk.indexOf(part, pos);
      if (at < 0) return false;
      pos = at + part.length;
    }
  }
  return true;
}

function matchFrom(p: string[], pi: number, k: string[], ki: number): boolean {
  while (pi < p.length) {
    const pc = p[pi] as string;
    if (pc === "**") {
      if (pi === p.length - 1) return true;
      for (let skip = ki; skip <= k.length; skip++) if (matchFrom(p, pi + 1, k, skip)) return true;
      return false;
    }
    if (ki >= k.length || !chunkMatches(pc, k[ki] as string)) return false;
    pi++;
    ki++;
  }
  return ki === k.length;
}

/** True when `pattern` includes the concrete key expression `key`. */
export function keyExprIncludes(pattern: string, key: string): boolean {
  if (pattern === key) return true;
  return matchFrom(pattern.split("/"), 0, key.split("/"), 0);
}

const isVerbatim = (chunk: string): boolean => chunk.startsWith("@");
const isWild = (chunk: string): boolean => chunk === "*" || chunk === "**" || chunk.includes("$*");

/** True when two chunks (neither is `**`) can both match some concrete chunk. */
function chunksIntersect(a: string, b: string): boolean {
  if (a === b) return true;
  const wa = isWild(a);
  const wb = isWild(b);
  if (!wa && !wb) return false;
  // A wildcard never matches a verbatim chunk (one starting with `@`).
  if ((wa && isVerbatim(b)) || (wb && isVerbatim(a))) return false;
  if (a === "*") return b.length > 0;
  if (b === "*") return a.length > 0;
  if (wa && !wb) return chunkMatches(a, b);
  if (wb && !wa) return chunkMatches(b, a);
  // Two `$*` chunks intersect when the fixed ends agree.
  const [pa, sa] = [a.slice(0, a.indexOf("$*")), a.slice(a.lastIndexOf("$*") + 2)];
  const [pb, sb] = [b.slice(0, b.indexOf("$*")), b.slice(b.lastIndexOf("$*") + 2)];
  return (pa.startsWith(pb) || pb.startsWith(pa)) && (sa.endsWith(sb) || sb.endsWith(sa));
}

function intersectFrom(a: string[], ai: number, b: string[], bi: number): boolean {
  const allStars = (x: string[], i: number): boolean => x.slice(i).every((c) => c === "**");
  if (ai >= a.length) return allStars(b, bi);
  if (bi >= b.length) return allStars(a, ai);
  const ac = a[ai] as string;
  const bc = b[bi] as string;
  if (ac === "**") {
    // `**` matches no chunk, or the other side's chunk (never a verbatim one).
    if (intersectFrom(a, ai + 1, b, bi)) return true;
    if (bc !== "**" && isVerbatim(bc)) return false;
    return intersectFrom(a, ai, b, bi + 1);
  }
  if (bc === "**") {
    if (intersectFrom(a, ai, b, bi + 1)) return true;
    if (isVerbatim(ac)) return false;
    return intersectFrom(a, ai + 1, b, bi);
  }
  return chunksIntersect(ac, bc) && intersectFrom(a, ai + 1, b, bi + 1);
}

/**
 * True when some concrete key expression is included by both patterns. A query key expression may
 * be a wildcard (`<key>/@adv/**`) as well as a queryable's, so routing a query to a queryable needs
 * intersection, not inclusion.
 */
export function keyExprIntersects(a: string, b: string): boolean {
  if (a === b) return true;
  return intersectFrom(a.split("/"), 0, b.split("/"), 0);
}
