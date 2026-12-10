// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/**
 * The eigen-decomposition of a symmetric 3x3 matrix by cyclic Jacobi rotations, into caller-owned
 * arrays so that it allocates nothing. `m` holds the matrix row-major and is destroyed; `values`
 * receives the eigenvalues and `vectors` the eigenvectors as the columns of a row-major matrix.
 */
export function eigenSymmetric3(m: Float64Array, values: Float64Array, vectors: Float64Array): void {
  vectors.fill(0);
  vectors[0] = vectors[4] = vectors[8] = 1;
  for (let sweep = 0; sweep < 24; sweep++) {
    const off = Math.abs(m[1]!) + Math.abs(m[2]!) + Math.abs(m[5]!);
    if (off < 1e-14) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      const apq = m[p * 3 + q] as number;
      if (Math.abs(apq) < 1e-300) continue;
      const theta = ((m[q * 3 + q] as number) - (m[p * 3 + p] as number)) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const kp = m[k * 3 + p] as number;
        const kq = m[k * 3 + q] as number;
        m[k * 3 + p] = c * kp - s * kq;
        m[k * 3 + q] = s * kp + c * kq;
      }
      for (let k = 0; k < 3; k++) {
        const pk = m[p * 3 + k] as number;
        const qk = m[q * 3 + k] as number;
        m[p * 3 + k] = c * pk - s * qk;
        m[q * 3 + k] = s * pk + c * qk;
      }
      for (let k = 0; k < 3; k++) {
        const kp = vectors[k * 3 + p] as number;
        const kq = vectors[k * 3 + q] as number;
        vectors[k * 3 + p] = c * kp - s * kq;
        vectors[k * 3 + q] = s * kp + c * kq;
      }
    }
  }
  values[0] = m[0] as number;
  values[1] = m[4] as number;
  values[2] = m[8] as number;
}
