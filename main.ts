// Two-phase Rubik's Cube solver with iterative shortening (min2phase-style),
// built for the make.fun "Build the best Rubik's Cube solver" bounty.
//
// Algorithm: Kociemba two-phase search over cubie coordinates (twist, flip,
// slice position in phase 1; corner permutation, UD-edge permutation and
// slice permutation in phase 2), with exact BFS pruning tables for the
// coordinate pairs. Unlike the house baseline (cubejs, first solution at
// most 22 moves), this solver keeps searching with a deterministic node
// budget: after a first solution it retries with total-length limits one
// move shorter at a time, and it also searches the inverse cube (and, when
// enabled, whole-cube rotations that move the phase-2 axis), keeping the
// shortest verified solution. All budgets are node counts, never the
// clock, so two executions on the same set write identical bytes.
//
// Cubie conventions follow Kociemba's facelet order (U, R, F, D, L, B),
// the same model the competition's checker uses.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model

const FACES = 'URFDLB';
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise quarter turns as cubie permutations (cubejs's model).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// All 18 moves (face * 3 + power; power 0 quarter, 1 half, 2 counter-quarter)
// as cubie permutations, built by composing the quarter turns.
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let pow = 0; pow < 3; pow++) {
    cur = multiply(cur, BASIC[face]);
    MOVES.push(cur);
  }
}

function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

function identityState() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function applyMove(state, m) {
  return multiply(state, MOVES[m]);
}

function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityState();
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

function invertState(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[s.cp[i]] = i;
    co[s.cp[i]] = (3 - s.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[s.ep[i]] = i;
    eo[s.ep[i]] = s.eo[i];
  }
  return { cp, co, ep, eo };
}

function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    const face = (m / 3) | 0, pow = m % 3;
    out.push(face * 3 + (pow === 1 ? 1 : 2 - pow));
  }
  return out;
}

// Merge adjacent same-face moves (and same-face moves separated only by
// their opposite face, which commutes) to shorten a found sequence.
function mergeMoves(moves) {
  let cur = moves.slice();
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 12) {
    changed = false;
    const out = [];
    for (const m of cur) {
      const f = (m / 3) | 0, p = m % 3;
      const top = out.length - 1;
      if (top >= 0 && ((out[top] / 3) | 0) === f) {
        const np = ((out[top] % 3) + 1 + (p + 1)) % 4; // total quarter turns mod 4
        out.pop();
        if (np === 1) out.push(f * 3);
        else if (np === 2) out.push(f * 3 + 1);
        else if (np === 3) out.push(f * 3 + 2);
        changed = true;
      } else out.push(m);
    }
    cur = out;
    // same face separated by the opposite face: A X A' -> X (A+A')
    for (let i = 0; i + 2 < cur.length; i++) {
      const f0 = (cur[i] / 3) | 0, f1 = (cur[i + 1] / 3) | 0, f2 = (cur[i + 2] / 3) | 0;
      if (f0 === f2 && f1 % 3 === f0 % 3 && f1 !== f0) {
        const np = ((cur[i] % 3) + 1 + (cur[i + 2] % 3) + 1) % 4;
        const mid = cur[i + 1];
        const merged = [];
        for (let k = 0; k < cur.length; k++) {
          if (k === i) { if (np === 1) merged.push(f0 * 3); else if (np === 2) merged.push(f0 * 3 + 1); else if (np === 3) merged.push(f0 * 3 + 2); merged.push(mid); }
          else if (k !== i + 1 && k !== i + 2) merged.push(cur[k]);
        }
        cur = merged;
        changed = true;
        break;
      }
    }
  }
  return cur;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    BINOM[n].push(k === 0 ? 1 : n === 0 ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
  }
}

function rankPerm(p, n) {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}

function unrankPerm(rank, n) {
  const out = new Array(n);
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let c = (rank / FACT[n - 1 - i]) | 0;
    rank %= FACT[n - 1 - i];
    for (let j = 0; j < n; j++) {
      if (used[j]) continue;
      if (c === 0) { out[i] = j; used[j] = true; break; }
      c--;
    }
  }
  return out;
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}

// Colex index of the set of positions holding the four slice edges (8..11).
function slicePosOf(ep) {
  let idx = 0, k = 0;
  for (let j = 0; j < 12; j++) if (ep[j] >= 8) { k++; idx += BINOM[j][k]; }
  return idx;
}

function unrankSlicePos(idx) {
  const pos = [];
  let p = 11;
  for (let k = 4; k >= 1; k--) {
    while (BINOM[p][k] > idx) p--;
    pos.push(p);
    idx -= BINOM[p][k];
    p--;
  }
  return pos.reverse();
}

const GOAL_SLICE_POS = slicePosOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

// ---------------------------------------------------------------- move tables

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_CP = 40320, N_EPUD = 40320, N_SP = 24;

const twistMove = new Uint16Array(N_TWIST * 18);
const flipMove = new Uint16Array(N_FLIP * 18);
const slicePosMove = new Uint16Array(N_SLICE * 18);
const cpMove = new Uint16Array(N_CP * 18);
const epUDMove = new Uint16Array(N_EPUD * 18);
const spMove = new Uint16Array(N_SP * 18);

const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2

// Moves allowed after a given previous move (index: lastMove + 1, 0 = none):
// on the same axis as the previous move, only a strictly larger face may
// follow (opposite faces commute, and same-face repeats merge, so every
// shortest solution has a canonical form obeying this).
const ALLOWED1 = [];
const ALLOWED2 = [];
for (let lm = -1; lm < 18; lm++) {
  const lf = lm >= 0 ? (lm / 3) | 0 : -1;
  const la = lf >= 0 ? lf % 3 : -1;
  const ok = (m) => lf < 0 || (((m / 3) | 0) % 3 !== la || ((m / 3) | 0) > lf);
  ALLOWED1.push(Array.from({ length: 18 }, (_, m) => m).filter(ok));
  ALLOWED2.push(P2_MOVES.filter(ok));
}

function buildMoveTables() {
  for (let t = 0; t < N_TWIST; t++) {
    const co = new Array(8).fill(0);
    let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; x = (x / 3) | 0; sum += co[i]; }
    co[7] = (3 - (sum % 3)) % 3;
    const st = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co, ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(multiply(st, MOVES[m]).co);
  }
  for (let f = 0; f < N_FLIP; f++) {
    const eo = new Array(12).fill(0);
    let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (f >> (10 - i)) & 1; sum += eo[i]; }
    eo[11] = sum % 2;
    const st = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo };
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipOf(multiply(st, MOVES[m]).eo);
  }
  for (let s = 0; s < N_SLICE; s++) {
    const pos = unrankSlicePos(s);
    const ep = new Array(12).fill(-1);
    pos.forEach((p, i) => { ep[p] = 8 + i; });
    let nxt = 0;
    for (let j = 0; j < 12; j++) if (ep[j] < 0) ep[j] = nxt++;
    const st = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) slicePosMove[s * 18 + m] = slicePosOf(multiply(st, MOVES[m]).ep);
  }
  for (let c = 0; c < N_CP; c++) {
    const cp = unrankPerm(c, 8);
    const st = { cp, co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) cpMove[c * 18 + m] = rankPerm(multiply(st, MOVES[m]).cp, 8);
  }
  for (let e = 0; e < N_EPUD; e++) {
    const ep = unrankPerm(e, 8).concat([8, 9, 10, 11]);
    const st = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
    for (const m of P2_MOVES) epUDMove[e * 18 + m] = rankPerm(multiply(st, MOVES[m]).ep.slice(0, 8), 8);
  }
  for (let s = 0; s < N_SP; s++) {
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(unrankPerm(s, 4).map((v) => v + 8));
    const st = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
    for (const m of P2_MOVES) spMove[s * 18 + m] = rankPerm(multiply(st, MOVES[m]).ep.slice(8).map((v) => v - 8), 4);
  }
}

// ---------------------------------------------------------------- pruning tables

function bfsPairs(sizeA, sizeB, moveA, moveB, moves, startA, startB) {
  const table = new Uint8Array(sizeA * sizeB).fill(255);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  const start = startA * sizeB + startB;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur % sizeB;
    const d = table[cur] + 1;
    for (const m of moves) {
      const na = moveA[a * 18 + m], nb = moveB[b * 18 + m];
      const ni = na * sizeB + nb;
      if (table[ni] === 255) { table[ni] = d; queue[tail++] = ni; }
    }
  }
  return table;
}

function bfsSingle(size, moveTable, moves) {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = table[cur] + 1;
    for (const m of moves) {
      const ni = moveTable[cur * 18 + m];
      if (table[ni] === 255) { table[ni] = d; queue[tail++] = ni; }
    }
  }
  return table;
}

const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
let pruneTwistSlice, pruneFlipSlice, pruneCpSlice, pruneEpSlice;
let twistDist, flipDist, cpDist;

function buildPruning() {
  pruneTwistSlice = bfsPairs(N_TWIST, N_SLICE, twistMove, slicePosMove, ALL_MOVES, 0, GOAL_SLICE_POS);
  pruneFlipSlice = bfsPairs(N_FLIP, N_SLICE, flipMove, slicePosMove, ALL_MOVES, 0, GOAL_SLICE_POS);
  pruneCpSlice = bfsPairs(N_CP, N_SP, cpMove, spMove, P2_MOVES, 0, 0);
  pruneEpSlice = bfsPairs(N_EPUD, N_SP, epUDMove, spMove, P2_MOVES, 0, 0);
  twistDist = bfsSingle(N_TWIST, twistMove, ALL_MOVES);
  flipDist = bfsSingle(N_FLIP, flipMove, ALL_MOVES);
  cpDist = bfsSingle(N_CP, cpMove, ALL_MOVES);
}

// ---------------------------------------------------------------- search

const ABORT = { abort: true };
let nodes = 0;
let nodeCap = 0;

function countNode() {
  if (++nodes > nodeCap) throw ABORT;
}

const MAX_DEPTH = 26;
const path1 = new Int32Array(MAX_DEPTH + 2);
const path2 = new Int32Array(MAX_DEPTH + 2);
const epScratchA = new Int8Array(12);
const epScratchB = new Int8Array(12);
let epInit = null;
let solutionMoves = null;
let curTotalLimit = 0;

function dfs2(depthLeft, cp, ep, sp, depth, lastMove) {
  countNode();
  const h = Math.max(pruneCpSlice[cp * 24 + sp], pruneEpSlice[ep * 24 + sp]);
  if (h > depthLeft) return false;
  if (h === 0) {
    solutionMoves = Array.from(path1.slice(0, curDepth1)).concat(Array.from(path2.slice(0, depth)));
    return true;
  }
  if (depthLeft === 0) return false;
  const allowed = ALLOWED2[lastMove + 1];
  for (let i = 0; i < allowed.length; i++) {
    const m = allowed[i];
    path2[depth] = m;
    if (dfs2(depthLeft - 1, cpMove[cp * 18 + m], epUDMove[ep * 18 + m], spMove[sp * 18 + m], depth + 1, m)) return true;
  }
  return false;
}

let curDepth1 = 0;

function dfs1(depthLeft, totalLeft, twist, flip, slicePos, cpC, depth, lastMove) {
  countNode();
  const h = Math.max(pruneTwistSlice[twist * 495 + slicePos], pruneFlipSlice[flip * 495 + slicePos]);
  if (h > depthLeft) return false;
  if (depthLeft === 0) {
    if (h !== 0) return false;
    // Reconstruct the edge permutation at this phase-1 goal by replaying
    // the path on the cube's initial ep (cheaper than copying ep at
    // every node of the phase-1 tree).
    let src = epScratchA, dst = epScratchB;
    for (let to = 0; to < 12; to++) src[to] = epInit[to];
    for (let d = 0; d < depth; d++) {
      const mp = MOVES[path1[d]].ep;
      for (let to = 0; to < 12; to++) dst[to] = src[mp[to]];
      const tmp = src; src = dst; dst = tmp;
    }
    const epUD = rankPerm(Array.from(src.slice(0, 8)), 8);
    const sp = rankPerm(Array.from(src.slice(8)).map((v) => v - 8), 4);
    curDepth1 = depth;
    return dfs2(totalLeft, cpC, epUD, sp, 0, lastMove);
  }
  const allowed = ALLOWED1[lastMove + 1];
  for (let i = 0; i < allowed.length; i++) {
    const m = allowed[i];
    path1[depth] = m;
    if (dfs1(depthLeft - 1, totalLeft - 1,
      twistMove[twist * 18 + m], flipMove[flip * 18 + m], slicePosMove[slicePos * 18 + m],
      cpMove[cpC * 18 + m], depth + 1, m)) return true;
  }
  return false;
}

// One full two-phase search: a solution of at most `limit` moves, or null.
function twoPhase(state, limit) {
  const twist = twistOf(state.co), flip = flipOf(state.eo);
  const slicePos = slicePosOf(state.ep), cpC = rankPerm(state.cp, 8);
  const lb1 = Math.max(pruneTwistSlice[twist * 495 + slicePos], pruneFlipSlice[flip * 495 + slicePos]);
  solutionMoves = null;
  curTotalLimit = limit;
  epInit = state.ep;
  for (let d1 = lb1; d1 <= limit; d1++) {
    if (dfs1(d1, limit, twist, flip, slicePos, cpC, 0, -1)) return solutionMoves;
  }
  return null;
}

function lowerBound(state) {
  const twist = twistOf(state.co), flip = flipOf(state.eo);
  const slicePos = slicePosOf(state.ep), cpC = rankPerm(state.cp, 8);
  return Math.max(
    pruneTwistSlice[twist * 495 + slicePos],
    pruneFlipSlice[flip * 495 + slicePos],
    twistDist[twist], flipDist[flip], cpDist[cpC],
  );
}

// Solve one variant of a cube: a first solution at 22, then iterative
// shortening toward the admissible lower bound. Each attempt gets its own
// node cap: a successful attempt is usually cheap, while the final
// attempt below the variant's two-phase minimum would otherwise burn the
// whole budget proving nothing.
function solveVariant(state, firstCap, attemptCap, firstLimit = 22) {
  let best = null;
  let used = 0;
  nodes = 0;
  nodeCap = firstCap;
  try {
    const first = twoPhase(state, firstLimit);
    if (first) best = mergeMoves(first);
  } catch (e) {
    if (e !== ABORT) throw e;
  }
  used += nodes;
  if (best) {
    const lb = lowerBound(state);
    let limit = best.length - 1;
    while (limit >= lb) {
      nodes = 0;
      nodeCap = attemptCap;
      let sol = null, aborted = false;
      try {
        sol = twoPhase(state, limit);
      } catch (e) {
        if (e !== ABORT) throw e;
        aborted = true;
      }
      used += nodes;
      if (aborted || !sol) break;
      const merged = mergeMoves(sol);
      if (merged.length >= best.length) break;
      best = merged;
      limit = best.length - 1;
    }
  }
  return { moves: best, nodes: used };
}

function verify(state, moves) {
  let s = state;
  for (const m of moves) s = multiply(s, MOVES[m]);
  return isSolved(s);
}

// ---------------------------------------------------- whole-cube rotations
// Searching the same physical cube in a rotated frame moves the phase-2
// axis (U/D, R/L or F/B), which gives genuinely different two-phase
// minima. A rotation is applied to the facelet string geometrically
// (each sticker's 3D position and normal are rotated), the rotated
// string's colours are relabelled by its own centres so the standard
// parser accepts it, and a solution found in the rotated frame is mapped
// back by the rotation's face preimage (verified against the checker).

const GEO = [
  { n: [0, 1, 0], rd: [0, 0, 1], cd: [1, 0, 0] },   // U
  { n: [1, 0, 0], rd: [0, -1, 0], cd: [0, 0, -1] },  // R
  { n: [0, 0, 1], rd: [0, -1, 0], cd: [1, 0, 0] },   // F
  { n: [0, -1, 0], rd: [0, 0, -1], cd: [1, 0, 0] },  // D
  { n: [-1, 0, 0], rd: [0, -1, 0], cd: [0, 0, 1] },  // L
  { n: [0, 0, -1], rd: [0, -1, 0], cd: [-1, 0, 0] }, // B
];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function faceletPerm(M) {
  const perm = new Array(54);
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const g = GEO[f];
    const pos = [
      g.n[0] + g.cd[0] * (c - 1) + g.rd[0] * (r - 1),
      g.n[1] + g.cd[1] * (c - 1) + g.rd[1] * (r - 1),
      g.n[2] + g.cd[2] * (c - 1) + g.rd[2] * (r - 1),
    ];
    const np = M(g.n), pp = M(pos);
    const f2 = GEO.findIndex((h) => h.n[0] === np[0] && h.n[1] === np[1] && h.n[2] === np[2]);
    const g2 = GEO[f2];
    const rel = [pp[0] - np[0], pp[1] - np[1], pp[2] - np[2]];
    perm[f * 9 + r * 3 + c] = f2 * 9 + (dot3(rel, g2.rd) + 1) * 3 + (dot3(rel, g2.cd) + 1);
  }
  return perm;
}

function rotateString(s, M) {
  const perm = faceletPerm(M);
  const s2 = new Array(54);
  for (let i = 0; i < 54; i++) s2[perm[i]] = s[i];
  const gamma = {};
  for (let f = 0; f < 6; f++) gamma[s2[f * 9 + 4]] = FACES[f];
  return s2.map((ch) => gamma[ch]).join('');
}

// pre[f] = the face that the rotation carries onto f; a solution move on
// face f in the rotated frame is a move on face pre[f] in the original.
function facePreimage(M) {
  const img = [];
  for (let f = 0; f < 6; f++) {
    const np = M(GEO[f].n);
    img[f] = GEO.findIndex((h) => h.n[0] === np[0] && h.n[1] === np[1] && h.n[2] === np[2]);
  }
  const pre = new Array(6);
  img.forEach((v, i) => { pre[v] = i; });
  return pre;
}

const ROT_Z = ([x, y, z]) => [-y, x, z];
const ROT_X = ([x, y, z]) => [x, -z, y];

// Per-variant node caps: a cap for the first-solution search and one for
// each shortening attempt (deterministic; tuned on the practice set so
// the whole set stays well inside the 60 s wall on one CPU).
const FIRST_CAP = 1200000;
const ATTEMPT_CAP = 3000000;

function solveCube(state, facelets) {
  if (isSolved(state)) return [];
  const variants = [{ state, map: (mv) => mv }];
  variants.push({ state: invertState(state), map: (mv) => invertMoves(mv) });
  for (const M of [ROT_Z, ROT_X]) {
    const pre = facePreimage(M);
    const rst = fromFacelets(rotateString(facelets, M));
    const fmap = (mv) => mv.map((m) => pre[(m / 3) | 0] * 3 + (m % 3));
    variants.push({ state: rst, map: fmap });
    variants.push({ state: invertState(rst), map: (mv) => fmap(invertMoves(mv)) });
  }
  let best = null;
  for (const v of variants) {
    if (v.state === null) continue;
    const { moves } = solveVariant(v.state, FIRST_CAP, ATTEMPT_CAP);
    if (moves) {
      const mapped = mergeMoves(v.map(moves));
      if (verify(state, mapped) && (!best || mapped.length < best.length)) best = mapped;
    }
    if (best && best.length <= lowerBound(state)) break;
  }
  if (!best) {
    // Fallback: a plain generous two-phase run on the cube itself,
    // allowing a first solution of up to 24 moves.
    const { moves } = solveVariant(state, 4000000, 4000000, 24);
    if (moves) {
      const mapped = mergeMoves(moves);
      if (verify(state, mapped)) best = mapped;
    }
  }
  return best ?? [];
}

// ---------------------------------------------------------------- main

buildMoveTables();
buildPruning();

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube, facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
