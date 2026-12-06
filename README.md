# CubeForge — a two-phase Rubik's Cube solver

A from-scratch Kociemba-style two-phase solver for the 3x3x3 cube, written
in TypeScript for Node 22 with no dependencies and no network access.

## How it works

The solver models the cube as cubies: 8 corners (permutation + orientation
mod 3) and 12 edges (permutation + orientation mod 2).

- **Phase 1** drives the cube into the subgroup H where every corner and
  edge is oriented and the four middle-slice edges sit in the middle layer.
  It searches by iterative deepening (IDA*) over the coordinates corner
  orientation (3^7), edge orientation (2^11) and middle-slice positions
  (C(12,4)), guided by two combined pruning tables built at startup by
  breadth-first search: (edge orientation, slice) and (corner orientation,
  slice).
- **Phase 2** works only inside H with the ten moves U/D/R2/L2/F2/B2,
  searching over corner permutation (8!), U/D-edge permutation (8!) and
  middle-edge permutation (4!), guided by a combined
  (corner permutation, middle-edge permutation) pruning table and a U/D-edge
  permutation pruning table, again by IDA*.
- The driver enumerates many shortest phase-1 solutions (up to 1500),
  ranks them by a lower bound on their total length, and tries phase 2
  for each, keeping the shortest total it finds. All search is bounded
  by a fixed number of nodes per cube — never by the wall clock — so two
  runs write byte-identical answers.

## Running it

```
node main.ts
```

It reads `/input/<id>/cube.txt` for each instance id (or
`$MAKEFUN_INPUT_DIR/<id>/cube.txt`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt`),
creating the output directories itself. Each answer is a whitespace-
separated list of face moves (`U`, `U2`, `U'`, ...). One run answers all
10 instances of a set well inside the 60-second budget.

## Practice-set result

On the kit's practice set: 10/10 cubes solved, average solution length
20.3 moves (worst 21), score 640,600 of 1,000,000.
