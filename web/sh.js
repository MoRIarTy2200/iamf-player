// AmbiX spherical harmonics (ACN order, SN3D normalisation) up to 3rd order.
// AmbiX axes: x = front, y = left, z = up.
(function (g) {
  const r3 = Math.sqrt(3), r58 = Math.sqrt(5 / 8), r15 = Math.sqrt(15), r38 = Math.sqrt(3 / 8);
  function shEval(x, y, z) {
    return [1, y, z, x,
      r3 * x * y, r3 * y * z, (3 * z * z - 1) / 2, r3 * x * z, r3 / 2 * (x * x - y * y),
      r58 * y * (3 * x * x - y * y), r15 * x * y * z, r38 * y * (5 * z * z - 1), z * (5 * z * z - 3) / 2,
      r38 * x * (5 * z * z - 1), r15 / 2 * z * (x * x - y * y), r58 * x * (x * x - 3 * y * y)];
  }
  function invert(A) {
    const n = A.length, M = A.map((r, i) => r.concat(r.map((_, j) => +(i === j))));
    for (let i = 0; i < n; i++) {
      let p = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
      [M[i], M[p]] = [M[p], M[i]];
      const d = M[i][i];
      for (let j = 0; j < 2 * n; j++) M[i][j] /= d;
      for (let k = 0; k < n; k++) if (k !== i) {
        const f = M[k][i];
        for (let j = 0; j < 2 * n; j++) M[k][j] -= f * M[i][j];
      }
    }
    return M.map(r => r.slice(n));
  }
  // Fixed sampling directions, used to derive the rotation matrix of each degree.
  const K = 24, dirs = [];
  for (let k = 0; k < K; k++) {
    const z = 1 - (2 * k + 1) / K, r = Math.sqrt(1 - z * z), a = k * Math.PI * (3 - Math.sqrt(5));
    dirs.push([r * Math.cos(a), r * Math.sin(a), z]);
  }
  const Y = dirs.map(d => shEval(...d)), pinv = [];
  for (let l = 1; l <= 3; l++) {
    const n = 2 * l + 1, o = l * l, G = [];
    for (let i = 0; i < n; i++) { G.push([]); for (let j = 0; j < n; j++) G[i].push(Y.reduce((s, y) => s + y[o + i] * y[o + j], 0)); }
    const Gi = invert(G);
    pinv[l] = Y.map(y => Gi.map(row => row.reduce((s, v, j) => s + v * y[o + j], 0)));
  }
  // R = row-major 3x3 matrix taking directions from world to head, in AmbiX axes.
  // Returns the 3x3, 5x5 and 7x7 blocks one after the other (83 values).
  function shRotation(R, out) {
    out = out || new Float32Array(83); out.fill(0);
    for (let k = 0; k < K; k++) {
      const [x, y, z] = dirs[k];
      const s = shEval(R[0] * x + R[1] * y + R[2] * z, R[3] * x + R[4] * y + R[5] * z, R[6] * x + R[7] * y + R[8] * z);
      let p = 0;
      for (let l = 1; l <= 3; l++) {
        const n = 2 * l + 1, o = l * l, q = pinv[l][k];
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out[p++] += s[o + i] * q[j];
      }
    }
    return out;
  }
  g.SH = { shEval, shRotation };
})(typeof window !== 'undefined' ? window : globalThis);
