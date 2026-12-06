// CubeForge — a from-scratch Kociemba-style two-phase Rubik's Cube solver.
//
// One program answers all 10 instances of a set in a single run:
//   node main.ts            (reads /input/<id>/cube.txt, writes /output/<id>/solution.txt)
//   MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories, as in the kit starter.
//
// Method (designed and written here from first principles; no existing solver was
// consulted or copied):
//   * Cubie model: 8 corners (permutation + orientation mod 3) and 12 edges
//     (permutation + orientation mod 2), with the six quarter-turn moves as the
//     standard permutation/orientation tables for a clockwise face turn.
//   * Phase 1 drives the cube into the subgroup H where every corner and edge is
//     oriented and the four middle-slice edges sit in the middle layer. It searches
//     by iterative deepening (IDA*) over the coordinates twist (3^7), flip (2^11)
//     and slice (C(12,4)), guided by two combined pruning tables built at startup
//     by breadth-first search: (flip,slice) and (twist,slice).
//   * Phase 2 works only inside H with the ten moves U/D/R2/L2/F2/B2, searching
//     over corner permutation (8!), U/D-edge permutation (8!) and middle-edge
//     permutation (4!), guided by a combined (corner-permutation, middle-edge)
//     pruning table and a U/D-edge pruning table, again by IDA*.
//   * The driver tries several phase-1 solutions and several phase-1 depths and
//     keeps the shortest total, spending a fixed, deterministic budget of search
//     nodes per cube. No wall clock is ever read, so two runs write identical bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF,
// DL, DB, FR, FL, BL, BR. Each entry is a clockwise quarter turn of one face as
// seen looking at that face: cp[to] is the corner that moves into position `to`,
// co[to] the twist it gains there; ep/eo likewise for edges. (These six tables
// are the definition of the moves, as published in the kit's cube definition.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A move number is face * 3 + power: power 0 quarter, 1 half, 2 counter-quarter.
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The cube a 54-letter facelet string names, or null when it names no cube.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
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
    cp[i] = j;
    co[i] = ori;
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
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply one basic quarter turn of face `face` to a cubie state (in place, on copies).
function turnFace(state, face) {
  const b = BASIC[face];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = state.cp[b.cp[to]]; co[to] = (state.co[b.cp[to]] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = state.ep[b.ep[to]]; eo[to] = (state.eo[b.ep[to]] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}

// Apply move number m (face + power) to a cubie state.
function applyMove(state, m) {
  let s = state;
  const face = (m / 3) | 0;
  for (let k = 0; k <= m % 3; k++) s = turnFace(s, face);
  return s;
}

function isSolved(state) {
  for (let i = 0; i < 8; i++) if (state.cp[i] !== i || state.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (state.ep[i] !== i || state.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates: encode / decode
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
// C(n, k) for small n, k.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = (k === 0 || k === n) ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}

// Corner orientation: sum co[i] * 3^i over i = 0..6 (co[7] follows from the sum).
function twistIndex(co) {
  let idx = 0;
  for (let i = 6; i >= 0; i--) idx = idx * 3 + co[i];
  return idx;
}
function twistToCo(idx) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = idx % 3; sum += co[i]; idx = (idx / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

// Edge orientation: sum eo[i] * 2^i over i = 0..10 (eo[11] follows from parity).
function flipIndex(eo) {
  let idx = 0;
  for (let i = 10; i >= 0; i--) idx = idx * 2 + eo[i];
  return idx;
}
function flipToEo(idx) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = idx % 2; sum += eo[i]; idx = (idx / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}

// Slice: which 4 of the 12 edge positions hold a middle-slice edge (edge 8..11),
// as a combination rank 0..494: rank = sum C(p_i, i+1) over the sorted positions.
function sliceIndex(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  let rank = 0;
  for (let i = 0; i < 4; i++) rank += CNK[pos[i]][i + 1];
  return rank;
}
function sliceToPositions(rank) {
  const pos = new Array(4);
  for (let i = 3; i >= 0; i--) {
    let p = i;
    while (CNK[p + 1][i + 1] <= rank) p++;
    pos[i] = p;
    rank -= CNK[p][i + 1];
  }
  return pos;
}

// Lehmer code of a permutation of 0..n-1.
function permIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx = idx * (n - i) + smaller;
  }
  return idx;
}
function indexToPerm(idx, n) {
  const p = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}

// ---------------------------------------------------------------------------
// Move tables over coordinates (built once at startup)
// ---------------------------------------------------------------------------

// 18 moves x coordinate size, flat: table[m * size + coord].
let twistMove, flipMove, sliceMove;
let cpMove2, epMove2, mMove2; // phase-2 moves only, 10 slots

// Phase-2 moves (global move numbers): U, U2, U', D, D2, D', R2, L2, F2, B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];
const OPP_FACE = [3, 4, 5, 0, 1, 2];

function buildMoveTables() {
  twistMove = new Uint16Array(18 * 2187);
  flipMove = new Uint16Array(18 * 2048);
  sliceMove = new Uint16Array(18 * 495);
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    const power = m % 3;
    for (let t = 0; t < 2187; t++) {
      let co = twistToCo(t);
      for (let k = 0; k <= power; k++) {
        const b = BASIC[face];
        const nc = new Array(8);
        for (let to = 0; to < 8; to++) nc[to] = (co[b.cp[to]] + b.co[to]) % 3;
        co = nc;
      }
      twistMove[m * 2187 + t] = twistIndex(co);
    }
    for (let fl = 0; fl < 2048; fl++) {
      let eo = flipToEo(fl);
      for (let k = 0; k <= power; k++) {
        const b = BASIC[face];
        const ne = new Array(12);
        for (let to = 0; to < 12; to++) ne[to] = (eo[b.ep[to]] + b.eo[to]) % 2;
        eo = ne;
      }
      flipMove[m * 2048 + fl] = flipIndex(eo);
    }
    for (let sl = 0; sl < 495; sl++) {
      let pos = sliceToPositions(sl); // positions holding middle edges
      const set = new Set(pos);
      for (let k = 0; k <= power; k++) {
        const b = BASIC[face];
        const nset = new Set();
        for (let to = 0; to < 12; to++) if (set.has(b.ep[to])) nset.add(to);
        set.clear();
        for (const v of nset) set.add(v);
      }
      const npos = [...set].sort((a, b2) => a - b2);
      let rank = 0;
      for (let i = 0; i < 4; i++) rank += CNK[npos[i]][i + 1];
      sliceMove[m * 495 + sl] = rank;
    }
  }
  cpMove2 = new Uint16Array(10 * 40320);
  epMove2 = new Uint16Array(10 * 40320);
  mMove2 = new Uint8Array(10 * 24);
  for (let s = 0; s < 10; s++) {
    const m = P2_MOVES[s];
    const face = (m / 3) | 0;
    const power = m % 3;
    for (let c = 0; c < 40320; c++) {
      let cp = indexToPerm(c, 8);
      for (let k = 0; k <= power; k++) {
        const b = BASIC[face];
        const nc = new Array(8);
        for (let to = 0; to < 8; to++) nc[to] = cp[b.cp[to]];
        cp = nc;
      }
      cpMove2[s * 40320 + c] = permIndex(cp);
    }
    for (let e = 0; e < 40320; e++) {
      let ep = indexToPerm(e, 8); // U/D edges at positions 0..7
      // Compose the whole phase-2 move as a 12-edge permutation first: a half
      // turn passes through states where middle edges leave the middle layer,
      // so the 8-element restriction is only valid for the composed move.
      let mep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      for (let k = 0; k <= power; k++) {
        const b = BASIC[face];
        const nm = new Array(12);
        for (let to = 0; to < 12; to++) nm[to] = mep[b.ep[to]];
        mep = nm;
      }
      const ne = new Array(8);
      for (let to = 0; to < 8; to++) ne[to] = ep[mep[to]];
      epMove2[s * 40320 + e] = permIndex(ne);
    }
    for (let mm = 0; mm < 24; mm++) {
      let mp = indexToPerm(mm, 4); // middle edges at positions 8..11, values 0..3
      let mep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      for (let k = 0; k <= power; k++) {
        const b = BASIC[face];
        const nm = new Array(12);
        for (let to = 0; to < 12; to++) nm[to] = mep[b.ep[to]];
        mep = nm;
      }
      const nm = new Array(4);
      for (let to = 0; to < 4; to++) nm[to] = mp[mep[to + 8] - 8];
      mMove2[s * 24 + mm] = permIndex(nm);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables (breadth-first search over coordinate spaces)
// ---------------------------------------------------------------------------

let sliceFlipPrune, sliceTwistPrune, cpMPrune, epPrune;

function bfsPrune(size, start, nextStates) {
  const dist = new Uint8Array(size);
  dist.fill(255);
  dist[start] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  let depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    depth++;
    while (head < levelEnd) {
      const cur = queue[head++];
      const ns = nextStates(cur);
      for (let i = 0; i < ns.length; i++) {
        const nxt = ns[i];
        if (dist[nxt] === 255) {
          dist[nxt] = depth;
          queue[tail++] = nxt;
        }
      }
    }
  }
  return dist;
}

function buildPruningTables() {
  // The phase-1 goal is the subgroup H: corners and edges oriented and the
  // four middle-slice edges in the middle layer (positions 8..11). In the
  // slice coordinate that is rank 494, not 0, so both phase-1 tables are
  // rooted at slice 494: distance 0 then means (flip 0, slice 494) and
  // (twist 0, slice 494), and h1 is 0 exactly on H. (The move graph is
  // undirected — every turn has its inverse among the 18 — so distance from
  // the goal is distance to the goal.)
  const SLICE_SOLVED = 494;
  // (flip, slice): index flip * 495 + slice; 18 moves.
  sliceFlipPrune = bfsPrune(2048 * 495, SLICE_SOLVED, (cur) => {
    const fl = (cur / 495) | 0;
    const sl = cur % 495;
    const out = new Array(18);
    for (let m = 0; m < 18; m++) out[m] = flipMove[m * 2048 + fl] * 495 + sliceMove[m * 495 + sl];
    return out;
  });
  // (twist, slice): index twist * 495 + slice; 18 moves.
  sliceTwistPrune = bfsPrune(2187 * 495, SLICE_SOLVED, (cur) => {
    const tw = (cur / 495) | 0;
    const sl = cur % 495;
    const out = new Array(18);
    for (let m = 0; m < 18; m++) out[m] = twistMove[m * 2187 + tw] * 495 + sliceMove[m * 495 + sl];
    return out;
  });
  // (corner perm, middle-edge perm): index cp * 24 + m; 10 phase-2 moves.
  cpMPrune = bfsPrune(40320 * 24, 0, (cur) => {
    const cp = (cur / 24) | 0;
    const mm = cur % 24;
    const out = new Array(10);
    for (let s = 0; s < 10; s++) out[s] = cpMove2[s * 40320 + cp] * 24 + mMove2[s * 24 + mm];
    return out;
  });
  // U/D-edge permutation: 10 phase-2 moves.
  epPrune = bfsPrune(40320, 0, (cur) => {
    const out = new Array(10);
    for (let s = 0; s < 10; s++) out[s] = epMove2[s * 40320 + cur];
    return out;
  });
}

// ---------------------------------------------------------------------------
// IDA* search with a deterministic node budget
// ---------------------------------------------------------------------------

const BUDGET_OUT = {};
// budget: { used, ceiling } — ceiling is the per-call node cap; throws BUDGET_OUT.
let budget = { used: 0, ceiling: 0 };

function h1(tw, fl, sl) {
  const a = sliceFlipPrune[fl * 495 + sl];
  const b = sliceTwistPrune[tw * 495 + sl];
  return a > b ? a : b;
}
function h2(cp, ep, mm) {
  const a = cpMPrune[cp * 24 + mm];
  const b = epPrune[ep];
  return a > b ? a : b;
}

// Phase-1 IDA*: collect up to `collect` move sequences of length <= maxDepth that
// reach twist = flip = slice = 0. `minLen` (when > 0) keeps only solutions at
// least that long, so a later round can sample longer phase-1 solutions instead
// of re-collecting the shortest ones. Returns the sequences (arrays of move numbers).
function searchPhase1(tw0, fl0, sl0, maxDepth, ceiling, collect, minLen) {
  const sols = [];
  const path = [];
  let tw = tw0;
  let fl = fl0;
  let sl = sl0;
  function dfs(g, bound, prevFace) {
    if (++budget.used > ceiling) throw BUDGET_OUT;
    const h = h1(tw, fl, sl);
    if (h === 0) {
      if (!minLen || path.length >= minLen) sols.push(path.slice());
      return sols.length >= collect;
    }
    if (g + h > bound) return false;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (face === OPP_FACE[prevFace] && face < prevFace) continue;
      const otw = tw;
      const ofl = fl;
      const osl = sl;
      tw = twistMove[m * 2187 + tw];
      fl = flipMove[m * 2048 + fl];
      sl = sliceMove[m * 495 + sl];
      path.push(m);
      const stop = dfs(g + 1, bound, face);
      path.pop();
      tw = otw;
      fl = ofl;
      sl = osl;
      if (stop) return true;
    }
    return false;
  }
  const h0 = h1(tw0, fl0, sl0);
  for (let bound = h0; bound <= maxDepth; bound++) {
    try {
      if (dfs(0, bound, -1)) break;
    } catch (e) {
      if (e !== BUDGET_OUT) throw e;
      break;
    }
    if (sols.length >= collect) break;
  }
  return sols;
}

// Phase-2 IDA*: collect up to `collect` sequences of length <= maxDepth that reach
// cp = ep = m = 0. `moves` are phase-2 slot indices 0..9.
function searchPhase2(cp0, ep0, m0, maxDepth, ceiling, collect) {
  const sols = [];
  const path = [];
  let cp = cp0;
  let ep = ep0;
  let mm = m0;
  function dfs(g, bound, prevFace) {
    if (++budget.used > ceiling) throw BUDGET_OUT;
    const h = h2(cp, ep, mm);
    if (h === 0) {
      sols.push(path.slice());
      return sols.length >= collect;
    }
    if (g + h > bound) return false;
    for (let s = 0; s < 10; s++) {
      const face = P2_FACE[s];
      if (face === prevFace) continue;
      if (face === OPP_FACE[prevFace] && face < prevFace) continue;
      const ocp = cp;
      const oep = ep;
      const omm = mm;
      cp = cpMove2[s * 40320 + cp];
      ep = epMove2[s * 40320 + ep];
      mm = mMove2[s * 24 + mm];
      path.push(s);
      const stop = dfs(g + 1, bound, face);
      path.pop();
      cp = ocp;
      ep = oep;
      mm = omm;
      if (stop) return true;
    }
    return false;
  }
  const h0 = h2(cp0, ep0, m0);
  for (let bound = h0; bound <= maxDepth; bound++) {
    try {
      if (dfs(0, bound, -1)) break;
    } catch (e) {
      if (e !== BUDGET_OUT) throw e;
      break;
    }
    if (sols.length >= collect) break;
  }
  return sols;
}

// Coordinates of the phase-2 state after applying phase-1 moves to the cube.
function phase2Coords(state, p1moves) {
  let s = state;
  for (const m of p1moves) s = applyMove(s, m);
  return {
    cp: permIndex(s.cp),
    ep: permIndex(s.ep.slice(0, 8)),
    m: permIndex(s.ep.slice(8, 12).map((v) => v - 8)),
  };
}

// ---------------------------------------------------------------------------
// Driver: solve one cube, spending a fixed node budget
// ---------------------------------------------------------------------------

const PER_CUBE_NODES = 20000000;

function solveCube(state) {
  const tw0 = twistIndex(state.co);
  const fl0 = flipIndex(state.eo);
  const sl0 = sliceIndex(state.ep);
  const h1v = h1(tw0, fl0, sl0);
  budget = { used: 0, ceiling: 0 };
  let best = null;
  const consider = (moves) => {
    if (moves && (!best || moves.length < best.length)) best = moves;
  };

  // Try phase 2 for one phase-1 solution, with a node allowance. Returns true
  // when a solution was found.
  function tryP2(p1, d2max, allowance) {
    const c2 = phase2Coords(state, p1);
    const h2v = h2(c2.cp, c2.ep, c2.m);
    if (d2max < h2v) return false;
    budget.ceiling = Math.min(PER_CUBE_NODES, budget.used + allowance);
    const s2 = searchPhase2(c2.cp, c2.ep, c2.m, d2max, budget.ceiling, 1);
    if (s2.length > 0) {
      consider(p1.concat(s2[0].map((s) => P2_MOVES[s])));
      return true;
    }
    return false;
  }

  // Round 1: enumerate many shortest phase-1 solutions. A longer phase 1 was
  // measured to leave longer phase-2 tails on this family, so the shortest
  // depth is where the good totals live. Rank the candidates by their lower
  // bound (phase-1 length + phase-2 heuristic) so the promising ones are
  // tried first, and skip any that cannot beat the best total found so far.
  // Phase-2 depth 11 is cheap (a few thousand nodes an attempt), so it is
  // tried for every candidate; depth 12 is ten times dearer and is reserved
  // for the most promising few when nothing short was found.
  budget.ceiling = Math.min(PER_CUBE_NODES, budget.used + 12000000);
  const p1sols = searchPhase1(tw0, fl0, sl0, 12, budget.ceiling, 1500);
  const ranked = p1sols.map((p1) => {
    const c2 = phase2Coords(state, p1);
    return { p1, lb: p1.length + h2(c2.cp, c2.ep, c2.m) };
  });
  ranked.sort((a, b) => a.lb - b.lb);
  for (const { p1, lb } of ranked) {
    if (budget.used >= PER_CUBE_NODES) break;
    if (best && lb >= best.length) continue;
    tryP2(p1, 11, 20000);
    if (best && best.length <= 19) break;
  }
  if ((!best || best.length > 21) && budget.used < PER_CUBE_NODES) {
    for (const { p1, lb } of ranked.slice(0, 150)) {
      if (budget.used >= PER_CUBE_NODES) break;
      if (best && lb >= best.length) continue;
      tryP2(p1, 12, 60000);
      if (best && best.length <= 20) break;
    }
  }

  // Round 2: if nothing was found at phase-2 depth 12 (rare), fall back to a
  // deeper phase-2 search on the most promising few phase-1 solutions.
  if (!best) {
    for (const { p1 } of ranked.slice(0, 5)) {
      if (best) break;
      if (budget.used >= PER_CUBE_NODES) break;
      tryP2(p1, 18, 3000000);
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Main: read the set, solve every cube, write the answers
// ---------------------------------------------------------------------------

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildMoveTables();
  buildPruningTables();
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    let text = '';
    try {
      const cubeText = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
      const state = fromFacelets(cubeText);
      if (state) {
        const moves = solveCube(state);
        if (moves) {
          // Safety: replay the solution before writing it out.
          let check = state;
          for (const m of moves) check = applyMove(check, m);
          if (isSolved(check)) text = moves.map(moveName).join(' ');
        }
      }
    } catch (e) {
      text = '';
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), text === '' ? '\n' : text + '\n');
  }
}

main();
