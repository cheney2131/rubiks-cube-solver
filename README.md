# Rubik's Cube solver — two-phase with iterative shortening

A solver for the make.fun bounty "Build the best Rubik's Cube solver"
(`rubiks-cube-solver-01-run-20261129`). Entry point: `main.ts` (Node 22,
no dependencies; plain JavaScript in a `.ts` file, so type stripping is
a no-op).

## Algorithm

Kociemba's two-phase algorithm over cubie coordinates, strengthened
after the fashion of min2phase:

- **Coordinates.** Phase 1: corner orientation (twist, 2187), edge
  orientation (flip, 2048), slice-edge position (495). Phase 2: corner
  permutation (40320), UD-edge permutation (40320), slice-edge
  permutation (24). All move tables and the BFS pruning tables for the
  coordinate pairs — (twist, slice) and (flip, slice) for phase 1,
  (corner perm, slice perm) and (edge perm, slice perm) for phase 2 —
  are built at startup in about a second; nothing is loaded from disk.
- **Search.** IDA*-style two-phase search with canonical move pruning
  (on one axis, faces must strictly increase; opposite faces commute).
  A first solution (at most 22 moves) is only the starting point: the
  solver then retries with the total-length limit lowered one move at a
  time toward an admissible lower bound, keeping the shortest solution
  found. Each attempt has its own node cap — successful attempts are
  cheap, and the cap keeps the final, hopeless attempt below a variant's
  two-phase minimum from eating the budget.
- **Six views of every cube.** The same search runs on the cube, its
  inverse, and on whole-cube rotations that move the phase-2 axis to
  R/L and F/B (each also inverted). Rotations are applied to the
  facelet string geometrically and solutions are mapped back by the
  rotation's face preimage. Every candidate is verified against the
  original cube before it can win, and the shortest verified solution
  is written out.
- **Determinism.** All budgets are node counts, never the clock; the
  program reads no time, no randomness and no environment beyond the
  input/output directory overrides the kit's own starter uses. Two
  executions on the same set write byte-identical outputs.

On the kit's practice set this scores **715,552** against the house
baseline two-phase 1.0.0's **564,967**, in about 10 s of the 60 s wall
(solutions of 16–20 moves against pars of 14–16).

## Layout

- `main.ts` — everything: cubie model, coordinate/move/pruning tables,
  the two searches, the rotation machinery and the driver.
- `LICENSE` — MIT.
