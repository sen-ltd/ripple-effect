// Generating a Ripple Effect board.
//
// Two knobs, and they behave completely differently.
//
// The **region partition** is chosen first and is not monotone in anything: it
// is the puzzle's skeleton, and a partition can be unsatisfiable all on its own,
// with no numbers written anywhere. Two size-1 regions sitting side by side are
// two 1s at distance 1. So step one is "draw a partition and ask the solver
// whether it has any solution at all", and a measurable share of them do not.
//
// The **givens** are monotone, and pleasantly so. A given is written on a cell
// whose value the intended solution already fixes, so adding one cannot change
// the intended solution — it can only remove rivals. Termination is free: in
// the worst case every cell becomes a given and the board is pinned by
// construction. Then run the walk backwards and drop every given that turns out
// not to be pulling its weight.

import {
  Puzzle,
  RULE_SETS,
  RuleSet,
  capacityFails,
  findRival,
  isComplete,
  makeBoard,
  makePuzzle,
  neighbours,
  propagateLines,
  propagatorFor,
  shuffle,
  solveOne,
  validate,
} from './ripple';

export interface Partition {
  n: number;
  regionOf: Int32Array;
  regions: number[][];
}

/**
 * Cut the board into connected regions by repeated random growth: seed on any
 * free cell, then keep absorbing a random free neighbour until the region hits
 * its target size or runs out of room.
 */
export function randomPartition(
  n: number,
  rng: () => number,
  maxSize: number,
  singletonChance = 0.12,
): Partition {
  const total = n * n;
  const regionOf = new Int32Array(total).fill(-1);
  const regions: number[][] = [];

  const free = shuffle(
    Array.from({ length: total }, (_, i) => i),
    rng,
  );

  for (const seed of free) {
    if (regionOf[seed] >= 0) continue;
    const id = regions.length;
    const cells = [seed];
    regionOf[seed] = id;
    // Size-1 regions are the interesting ones and the dangerous ones: free
    // information for the solver, and the fastest route to a partition with no
    // solutions at all. Their share is the single biggest lever on how often a
    // fresh partition is dead on arrival.
    const want = rng() < singletonChance ? 1 : 2 + Math.floor(rng() * (maxSize - 1));
    while (cells.length < want) {
      const options: number[] = [];
      for (const k of cells) {
        for (const m of neighbours(k, n)) if (regionOf[m] < 0) options.push(m);
      }
      if (!options.length) break;
      const pick = options[Math.floor(rng() * options.length)];
      regionOf[pick] = id;
      cells.push(pick);
    }
    regions.push(cells);
  }

  return { n, regionOf, regions };
}

/**
 * The cheap half of "is this partition hopeless": every size-1 region is a
 * forced 1, and two forced 1s a single step apart in a line break the ripple
 * rule immediately. Catches a chunk of the dead partitions without running the
 * solver, and is the smallest possible demonstration that a Ripple Effect board
 * can be unsatisfiable while containing no numbers.
 */
export function hasAdjacentSingletons(part: Partition): boolean {
  const { n, regionOf, regions } = part;
  for (let k = 0; k < n * n; k++) {
    if (regions[regionOf[k]].length !== 1) continue;
    for (const m of neighbours(k, n)) {
      if (regions[regionOf[m]].length === 1) return true;
    }
  }
  return false;
}

/**
 * Everything that can be said against a partition without searching: the two
 * counting tests plus the domain-aware line rule at its first fixpoint.
 *
 * Written to be a prefilter — skip the solver on partitions that are obviously
 * hopeless — and then measured, and it is *slower* than not having it. A dead
 * partition is dead for reasons the ordinary propagators hit within a few
 * rounds, so `solveOne` already refutes it almost immediately, while this
 * function pays to rebuild the line structures every time. See section 3 of the
 * stats output. It stays because it explains *why* a partition is dead, one
 * named reason at a time, which is worth having even though it saves nothing.
 */
export function looksDead(part: Partition): boolean {
  if (hasAdjacentSingletons(part)) return true;
  const p = makePuzzle(part.n, part.regionOf, new Int32Array(part.n * part.n));
  if (capacityFails(p)) return true;
  return !propagateLines(makeBoard(p), p);
}

export interface Generated {
  puzzle: Puzzle;
  solution: Int32Array;
  /** weakest rule set that decides every cell with no search */
  difficulty: RuleSet;
  partitionsTried: number;
  givensBeforePrune: number;
}

export function decidesEveryCell(p: Puzzle, rules: RuleSet): boolean {
  const b = makeBoard(p);
  if (!propagatorFor(rules)(b, p)) return false;
  return isComplete(b);
}

export function difficultyOf(p: Puzzle): RuleSet | null {
  for (const rs of RULE_SETS) if (decidesEveryCell(p, rs)) return rs;
  return null;
}

export interface GenerateOptions {
  level?: RuleSet;
  maxRegion?: number;
  maxAttempts?: number;
  /** skip the uniqueness work — used to measure rule sets without circularity */
  mode?: 'unique' | 'any';
  /** how many givens to seed before the counterexample walk starts */
  seedGivens?: number;
  /** rule set the rival search runs on; 'probe' is slower per node but branches less */
  rivalRules?: RuleSet;
  /** share of regions seeded at size 1 */
  singletonChance?: number;
}

export const defaultMaxRegion = (n: number): number => (n <= 6 ? 5 : n <= 8 ? 6 : 7);

export function generate(n: number, rng: () => number, opts: GenerateOptions = {}): Generated {
  const level = opts.level ?? 'lines';
  const maxRegion = opts.maxRegion ?? defaultMaxRegion(n);
  const maxAttempts = opts.maxAttempts ?? 400;
  const mode = opts.mode ?? 'unique';
  const rivalRules = opts.rivalRules ?? 'probe';
  const singletonChance = opts.singletonChance ?? 0.12;
  const total = n * n;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // No prefilter here on purpose: solveOne refutes a dead partition faster
    // than looksDead can decide to skip it. Measured, not assumed.
    const part = randomPartition(n, rng, maxRegion, singletonChance);
    const bare = makePuzzle(n, part.regionOf, new Int32Array(total));
    const solution = solveOne(bare, 'lines');
    if (!solution) continue;

    const build = (cells: number[]): Puzzle => {
      const givens = new Int32Array(total);
      for (const k of cells) givens[k] = solution[k];
      return makePuzzle(n, part.regionOf, givens);
    };

    // A size-1 region hands you its value for free, so writing a given on it
    // would be pure decoration. Keep them out of the pool entirely.
    const writable = Array.from({ length: total }, (_, k) => k).filter(
      (k) => part.regions[part.regionOf[k]].length > 1,
    );
    const seed = opts.seedGivens ?? Math.max(1, Math.round(writable.length * 0.12));
    let givenCells = shuffle(writable, rng).slice(0, seed);

    if (mode === 'any') {
      const p = build(givenCells);
      return {
        puzzle: p,
        solution,
        difficulty: difficultyOf(p) ?? 'probe',
        partitionsTried: attempt,
        givensBeforePrune: givenCells.length,
      };
    }

    // --- the counterexample walk -------------------------------------------
    //
    // Every given is written on a cell the intended solution already fixes, so
    // the intended solution survives untouched and only rivals die. Prefer a
    // cell where the current rival actually disagrees — that one kills it
    // outright.
    let pinned = false;
    for (let guard = 0; guard <= writable.length; guard++) {
      const p = build(givenCells);
      const rival = findRival(p, solution, rivalRules);
      if (!rival) {
        pinned = true;
        break;
      }
      const taken = new Set(givenCells);
      const direct = writable.filter((k) => !taken.has(k) && rival[k] !== solution[k]);
      const pool = direct.length ? direct : writable.filter((k) => !taken.has(k));
      if (!pool.length) break;
      givenCells = [...givenCells, shuffle(pool, rng)[0]];
    }
    if (!pinned) continue;

    // Unique is not the same as *solvable by propagation*: a board can have
    // exactly one solution that no sound rule set reaches without guessing, and
    // shipping those would leave the demo's hint button with nothing to say.
    const solvableAt = (cells: number[]): RuleSet | null => {
      const d = difficultyOf(build(cells));
      return d && RULE_SETS.indexOf(d) <= RULE_SETS.indexOf(level) ? d : null;
    };

    while (!solvableAt(givenCells)) {
      const taken = new Set(givenCells);
      const rest = writable.filter((k) => !taken.has(k));
      if (!rest.length) break;
      givenCells = [...givenCells, shuffle(rest, rng)[0]];
    }
    if (!solvableAt(givenCells)) continue;

    const givensBeforePrune = givenCells.length;

    // --- the redundancy sweep ----------------------------------------------
    //
    // Run the walk backwards: a given only earns its place if taking it away
    // costs the board something. The test is "can the rule set still finish
    // it", which is strictly stronger than uniqueness — a rule set that decides
    // every cell has also *proved* the board unique, because every propagator
    // here is sound.
    for (const victim of shuffle(givenCells, rng)) {
      const kept = givenCells.filter((k) => k !== victim);
      if (solvableAt(kept)) givenCells = kept;
    }

    const p = build(givenCells);
    if (!validate(solution, p)) continue;
    const difficulty = difficultyOf(p);
    if (!difficulty || RULE_SETS.indexOf(difficulty) > RULE_SETS.indexOf(level)) continue;

    return {
      puzzle: p,
      solution,
      difficulty,
      partitionsTried: attempt,
      givensBeforePrune,
    };
  }

  throw new Error(`generate: gave up after ${maxAttempts} attempts at n=${n}`);
}

export interface PuzzleJSON {
  n: number;
  regionOf: number[];
  givens: [number, number][];
}

export function puzzleToJSON(p: Puzzle): PuzzleJSON {
  const givens: [number, number][] = [];
  for (let k = 0; k < p.givens.length; k++) if (p.givens[k]) givens.push([k, p.givens[k]]);
  return { n: p.n, regionOf: Array.from(p.regionOf), givens };
}

export function puzzleFromJSON(data: PuzzleJSON): Puzzle {
  const givens = new Int32Array(data.n * data.n);
  for (const [k, v] of data.givens) givens[k] = v;
  return makePuzzle(data.n, data.regionOf, givens);
}
