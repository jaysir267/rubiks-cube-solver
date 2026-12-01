// Rubik's Cube solver for make.fun's rubiks-cube-solver-01: Kociemba's two-phase algorithm with generated move and
// pruning tables, searched from 48 views of each cube (the 24 whole-cube rotations and the inverse of each) under
// fixed node budgets, keeping the shortest solution found. Deterministic: the search counts nodes, never the clock,
// so two executions write the same bytes. Node builtins only; tables are generated at startup, nothing is read but
// the instance files.
//
// Coordinates (Kociemba's, as in the public two-phase literature): phase 1 drives (twist, flip, slice) to zero, into
// the subgroup <U, D, R2, F2, L2, B2>; phase 2 solves inside it with (URtoDF, URFtoDLF, FRtoBR mod 24, parity).
// A view is a conjugation of the cube by a whole-cube rotation (and optionally inversion): the two-phase search is
// not symmetric under those, so different views find different lengths, and the shortest mapped-back solution wins.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model (cubies)

const FACES = 'URFDLB';
const [URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB] = [0, 1, 2, 3, 4, 5, 6, 7];
const [UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

// The six clockwise quarter turns as cubie permutations / orientation deltas.
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const f9 = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f9('U', 9), f9('R', 1), f9('F', 3)], [f9('U', 7), f9('F', 1), f9('L', 3)],
  [f9('U', 1), f9('L', 1), f9('B', 3)], [f9('U', 3), f9('B', 1), f9('R', 3)],
  [f9('D', 3), f9('F', 9), f9('R', 7)], [f9('D', 1), f9('L', 9), f9('F', 7)],
  [f9('D', 7), f9('B', 9), f9('L', 7)], [f9('D', 9), f9('R', 9), f9('B', 7)],
];
const EDGE_FACELET = [
  [f9('U', 6), f9('R', 2)], [f9('U', 8), f9('F', 2)], [f9('U', 4), f9('L', 2)], [f9('U', 2), f9('B', 2)],
  [f9('D', 6), f9('R', 8)], [f9('D', 2), f9('F', 8)], [f9('D', 4), f9('L', 8)], [f9('D', 8), f9('B', 8)],
  [f9('F', 6), f9('R', 4)], [f9('F', 4), f9('L', 6)], [f9('B', 6), f9('L', 4)], [f9('B', 4), f9('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    return c;
  }
}

/** The inverse cube state: solving it and inverting the sequence solves the original. */
function invertCube(cube) {
  const c = new Cube();
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) cp[cube.cp[i]] = i;
  for (let i = 0; i < 8; i++) co[cube.cp[i]] = (3 - cube.co[i]) % 3;
  for (let i = 0; i < 12; i++) ep[cube.ep[i]] = i;
  for (let i = 0; i < 12; i++) eo[cube.ep[i]] = cube.eo[i];
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invertMove = (m) => ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : m % 3 === 0 ? 2 : 0);
const invertSeq = (ms) => ms.slice().reverse().map(invertMove);

// ------------------------------------------------------------------ whole-cube rotations (views)

// Facelet geometry: index -> [position, outward normal] on the unit cube (x = R, y = U, z = F).
function faceletGeom(i) {
  const face = (i / 9) | 0, r = ((i % 9) / 3) | 0, c = i % 3;
  switch (face) {
    case 0: return [[c - 1, 1, r - 1], [0, 1, 0]];   // U: row 0 is the B side
    case 1: return [[1, 1 - r, 1 - c], [1, 0, 0]];   // R: column 0 is the F side
    case 2: return [[c - 1, 1 - r, 1], [0, 0, 1]];   // F
    case 3: return [[c - 1, -1, 1 - r], [0, -1, 0]]; // D: row 0 is the F side
    case 4: return [[-1, 1 - r, c - 1], [-1, 0, 0]]; // L: column 0 is the B side
    default: return [[1 - c, 1 - r, -1], [0, 0, -1]]; // B: column 0 is the R side
  }
}
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

function buildRotations() {
  const idx = new Map();
  for (let i = 0; i < 54; i++) {
    const [p, n] = faceletGeom(i);
    idx.set(p.join(',') + '|' + n.join(','), i);
  }
  const mats = [];
  const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  for (const px of axes) for (const py of axes) {
    if (px.some((v, k) => v !== 0 && py[k] !== 0)) continue;
    const pz = [px[1] * py[2] - px[2] * py[1], px[2] * py[0] - px[0] * py[2], px[0] * py[1] - px[1] * py[0]];
    mats.push([px, py, pz]);
  }
  const apply = (M, v) => [
    M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
    M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
    M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
  ];
  return mats.map((M) => {
    const Minv = [0, 1, 2].map((r) => [0, 1, 2].map((c) => M[c][r]));
    const perm = new Array(54);
    for (let i = 0; i < 54; i++) {
      const [p, n] = faceletGeom(i);
      perm[i] = idx.get(apply(Minv, p).join(',') + '|' + apply(Minv, n).join(','));
    }
    const faceMap = new Array(6); // face in the rotated frame -> face in the original frame
    const relabel = new Array(6); // colour letter of face f -> letter of the face M sends it to
    for (let f = 0; f < 6; f++) {
      const g = NORMALS.findIndex((n) => n.join() === apply(M, NORMALS[f]).join());
      faceMap[g] = f;
      relabel[f] = g;
    }
    return { perm, faceMap, relabel };
  });
}
const ROTATIONS = buildRotations();

function rotateFacelets(s, rot) {
  let out = '';
  for (let i = 0; i < 54; i++) out += FACES[rot.relabel[FACES.indexOf(s[rot.perm[i]])]];
  return out;
}

// View order: the identity rotation first (plain, then inverse), then every other rotation the same way.
const ID_ROT = ROTATIONS.findIndex((r) => r.faceMap.every((f, g) => f === g));
const VIEWS = [];
VIEWS.push({ rot: ROTATIONS[ID_ROT], inv: false }, { rot: ROTATIONS[ID_ROT], inv: true });
for (let i = 0; i < ROTATIONS.length; i++) {
  if (i === ID_ROT) continue;
  VIEWS.push({ rot: ROTATIONS[i], inv: false }, { rot: ROTATIONS[i], inv: true });
}

// ------------------------------------------------------------------ coordinates

const Cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const rotateLeft = (a, l, r) => { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; };
const rotateRight = (a, l, r) => { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; };

/** Lehmer-style index of the cubies start..end within the corner or edge permutation. */
function permutationIndex(corners, start, end, fromEnd = false) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(maxOur + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { rotateRight(our, 0, j); k--; }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = Cnk(maxAll - j, x + 1);
          if (a - c >= 0) { perm[j] = our[maxOur - x]; a -= c; x--; }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0, b = 0, x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) { a += Cnk(maxAll - j, x + 1); our[maxOur - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) { a += Cnk(j, x + 1); our[x] = perm[j]; x++; }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { rotateLeft(our, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i]; return v; },
  },
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i]; return v; },
  },
  URFtoDLF: permutationIndex(true, 0, 5),
  URtoUL: permutationIndex(false, 0, 2),
  UBtoDF: permutationIndex(false, 3, 5),
  URtoDF: permutationIndex(false, 0, 5),
  FRtoBR: permutationIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ tables

const N_TWIST = 2187, N_FLIP = 2048, N_FRtoBR = 11880, N_SLICE1 = 495, N_SLICE2 = 24;
const N_URFtoDLF = 20160, N_URtoDF = 20160, N_URtoUL = 1320, N_UBtoDF = 1320;

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T = {};

function moveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      const mv = BASIC[j];
      for (let k = 0; k < 3; k++) {
        if (corners) {
          const cp = new Array(8), co = new Array(8);
          for (let t = 0; t < 8; t++) { const fr = mv.cp[t]; cp[t] = cube.cp[fr]; co[t] = (cube.co[fr] + mv.co[t]) % 3; }
          cube.cp = cp; cube.co = co;
        } else {
          const ep = new Array(12), eo = new Array(12);
          for (let t = 0; t < 12; t++) { const fr = mv.ep[t]; ep[t] = cube.ep[fr]; eo[t] = (cube.eo[fr] + mv.eo[t]) % 2; }
          cube.ep = ep; cube.eo = eo;
        }
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      // one more quarter turn restores the cube
      if (corners) {
        const cp = new Array(8), co = new Array(8);
        for (let t = 0; t < 8; t++) { const fr = mv.cp[t]; cp[t] = cube.cp[fr]; co[t] = (cube.co[fr] + mv.co[t]) % 3; }
        cube.cp = cp; cube.co = co;
      } else {
        const ep = new Array(12), eo = new Array(12);
        for (let t = 0; t < 12; t++) { const fr = mv.ep[t]; ep[t] = cube.ep[fr]; eo[t] = (cube.eo[fr] + mv.eo[t]) % 2; }
        cube.ep = ep; cube.eo = eo;
      }
    }
  }
  return table;
}

function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  T.merge = new Int32Array(336 * 336);
  const a = new Cube(), b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ------------------------------------------------------------------ the two-phase search

/**
 * Two-phase search on one view of a cube, under a node budget. With `first`, stops at the first solution of at most
 * maxLength moves; otherwise keeps enumerating phase-1 solutions for shorter totals until the budget is spent.
 * Returns {moves, spent}: moves null when nothing within maxLength was found.
 */
function solveView(cube, maxLength, nodeBudget, first) {
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const sTwist = T.sliceTwist, sFlip = T.sliceFlip, sURF = T.sliceURFtoDLFParity, sUR = T.sliceURtoDFParity;
  const mTwist = T.twist, mFlip = T.flip, mFR = T.FRtoBR, mURF = T.URFtoDLF, mURtoDF = T.URtoDF, mURtoUL = T.URtoUL, mUBtoDF = T.UBtoDF, merge = T.merge;

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodeBudget) { stop = true; return false; }
    const dA = sUR[(urtodf * N_SLICE2 + frtobr) * 2 + parity];
    const dB = sURF[(urftodlf * N_SLICE2 + frtobr) * 2 + parity];
    const dist = dA > dB ? dA : dB;
    if (togo === 0) return dist === 0;
    if (dist > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, mURtoDF[urtodf * 18 + m], mURF[urftodlf * 18 + m], mFR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0, urtoul = urtoul0, ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = mURF[urftodlf * 18 + m];
      frtobr = mFR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = mURtoUL[urtoul * 18 + m];
      ubtodf = mUBtoDF[ubtodf * 18 + m];
    }
    const urtodf = merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const dA = sUR[(urtodf * N_SLICE2 + frtobr) * 2 + parity];
    const dB = sURF[(urftodlf * N_SLICE2 + frtobr) * 2 + parity];
    const d2min = dA > dB ? dA : dB;
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodeBudget) { stop = true; return; }
    const dA = sFlip[flip * N_SLICE1 + slice];
    const dB = sTwist[twist * N_SLICE1 + slice];
    const dist = dA > dB ? dA : dB;
    if (togo === 0) {
      if (dist === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, mFlip[flip * 18 + m], mTwist[twist * 18 + m], (mFR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, spent: Math.min(spent, nodeBudget) };
}

// ------------------------------------------------------------------ solution cleanup

const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B

/** Merge same-face neighbours, using that opposite faces commute to bring same faces together. Length never grows. */
function simplify(ms) {
  const arr = ms.slice();
  const face = (m) => (m / 3) | 0;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i + 1 < arr.length; i++) {
      if (face(arr[i]) === face(arr[i + 1])) {
        const q = (arr[i] % 3 + 1) + (arr[i + 1] % 3 + 1);
        if (q % 4 === 0) arr.splice(i, 2);
        else arr.splice(i, 2, face(arr[i]) * 3 + (q % 4) - 1);
        changed = true;
        break;
      }
    }
    if (changed) continue;
    for (let i = 0; i < arr.length && !changed; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        if (face(arr[j]) === face(arr[i])) {
          let ok = true;
          for (let k = i + 1; k < j; k++) if (face(arr[k]) !== OPP[face(arr[i])]) { ok = false; break; }
          if (ok) {
            const [x] = arr.splice(j, 1);
            arr.splice(i + 1, 0, x);
            changed = true;
          }
          break;
        }
        if (face(arr[j]) !== OPP[face(arr[i])]) break;
      }
    }
  }
  return arr;
}

// ------------------------------------------------------------------ driver

const TARGET_LEN = 17;          // stop improving a cube at this length: at most par + 3 on any drawn cube
const GLOBAL_NODE_CAP = 520000000;
const PER_CUBE_NODE_CAP = 68000000;
const STAGE_BUDGETS = [600000, 2400000, 9000000]; // per view, per stage, after the fallback pass

let globalSpent = 0;

function solveCube(facelets, allowance) {
  const cubeCap = Math.min(PER_CUBE_NODE_CAP, allowance);
  const base = Cube.fromFacelets(facelets);
  if (base === null) return [];
  if (base.isSolved()) return [];

  // Per-view cube states, built once.
  const viewCubes = VIEWS.map(({ rot, inv }) => {
    let c = Cube.fromFacelets(rotateFacelets(facelets, rot));
    if (inv) c = invertCube(c);
    return c;
  });

  let best = null;
  let bestLen = 99;
  let spentTotal = 0;
  const viewBest = new Array(VIEWS.length).fill(99); // shortest each view has produced, for view ordering

  const consider = (viewIdx, moves) => {
    if (moves === null) return;
    let ms = moves;
    const { rot, inv } = VIEWS[viewIdx];
    if (inv) ms = invertSeq(ms);
    ms = ms.map((m) => rot.faceMap[(m / 3) | 0] * 3 + (m % 3));
    ms = simplify(ms);
    if (ms.length < viewBest[viewIdx]) viewBest[viewIdx] = ms.length;
    if (ms.length < bestLen) { best = ms; bestLen = ms.length; }
  };

  // Fallback: the plain first-solution search, so every cube always has an answer. Two-phase finds a solution of
  // at most 22 moves for virtually every cube; the wider second attempt covers the rare exception.
  {
    let r = solveView(viewCubes[0], 22, 4000000, true);
    if (r.moves === null) r = solveView(viewCubes[0], 28, 20000000, true);
    spentTotal += r.spent;
    consider(0, r.moves);
  }

  for (let s = 0; s < STAGE_BUDGETS.length; s++) {
    if (bestLen <= TARGET_LEN || spentTotal >= cubeCap) break;
    // Later stages spend first on the views that have produced the shortest solutions for this cube so far.
    const order = VIEWS.map((_, v) => v);
    if (s > 0) order.sort((a, b) => viewBest[a] - viewBest[b] || a - b);
    for (const v of order) {
      if (bestLen <= TARGET_LEN || spentTotal >= cubeCap) break;
      const r = solveView(viewCubes[v], best === null ? 24 : bestLen - 1, STAGE_BUDGETS[s], false);
      spentTotal += r.spent;
      consider(v, r.moves);
    }
  }
  globalSpent += spentTotal;
  return best ?? [];
}

// ------------------------------------------------------------------ main

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
const ids = readdirSync(I).sort().filter((id) => existsSync(join(I, id, 'cube.txt')));
for (let idx = 0; idx < ids.length; idx++) {
  const id = ids[idx];
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  // Fair share of the global node budget, with unused shares rolling forward to the remaining cubes.
  const allowance = Math.max(0, (GLOBAL_NODE_CAP - globalSpent) / (ids.length - idx));
  const moves = solveCube(facelets, allowance);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
