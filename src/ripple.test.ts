import { describe, expect, it } from 'vitest';
import {
  RULE_SETS,
  RuleSet,
  bit,
  capacityFails,
  capacityTable,
  colOf,
  countByCells,
  countByRegions,
  countWithRules,
  findRival,
  isComplete,
  lineCapacity,
  linesOf,
  makeBoard,
  makePuzzle,
  maxPacked,
  maxValue,
  mulberry32,
  only,
  permutations,
  popcount,
  propagateHidden,
  propagateLines,
  propagateRegion,
  propagateRipple,
  propagatorFor,
  rippleReach,
  rowOf,
  solveOne,
  stepsFor,
  toGrid,
  validate,
} from './ripple';
import {
  difficultyOf,
  generate,
  hasAdjacentSingletons,
  looksDead,
  puzzleFromJSON,
  puzzleToJSON,
  randomPartition,
} from './generate';

const rng = mulberry32(4242);

/** A puzzle from a plain region map, one character per cell. */
function fromMap(map: string[], givens: Record<number, number> = {}) {
  const n = map.length;
  const flat = map.join('').replace(/\s/g, '');
  expect(flat.length).toBe(n * n);
  const ids = new Map<string, number>();
  const regionOf = new Int32Array(n * n);
  for (let k = 0; k < flat.length; k++) {
    const ch = flat[k];
    if (!ids.has(ch)) ids.set(ch, ids.size);
    regionOf[k] = ids.get(ch) as number;
  }
  const g = new Int32Array(n * n);
  for (const [k, v] of Object.entries(givens)) g[Number(k)] = v;
  return makePuzzle(n, regionOf, g);
}

describe('geometry', () => {
  it('maps cells to rows and columns', () => {
    expect(rowOf(13, 5)).toBe(2);
    expect(colOf(13, 5)).toBe(3);
  });

  it('gives a 1 a reach of one step and a 3 a reach of three', () => {
    // centre of a 7x7 board, so nothing is clipped by an edge
    expect(rippleReach(24, 1, 7).sort((a, b) => a - b)).toEqual([17, 23, 25, 31]);
    expect(rippleReach(24, 3, 7).length).toBe(12);
  });

  it('clips the reach at the board edge', () => {
    // top-left corner: only right and down exist
    expect(rippleReach(0, 2, 5).sort((a, b) => a - b)).toEqual([1, 2, 5, 10]);
  });

  it('is symmetric — if a reaches b with v, b reaches a with v', () => {
    const n = 6;
    for (let k = 0; k < n * n; k++) {
      for (let v = 1; v <= 4; v++) {
        for (const m of rippleReach(k, v, n)) {
          expect(rippleReach(m, v, n)).toContain(k);
        }
      }
    }
  });
});

describe('bitmask helpers', () => {
  it('reads a singleton domain and rejects the rest', () => {
    expect(only(bit(3))).toBe(3);
    expect(only(bit(3) | bit(5))).toBe(0);
    expect(only(0)).toBe(0);
  });

  it('counts bits', () => {
    expect(popcount(0)).toBe(0);
    expect(popcount(bit(1) | bit(4) | bit(7))).toBe(3);
  });
});

describe('the partition is already a constraint', () => {
  it('spots two size-1 regions sitting next to each other', () => {
    //  a b . .     a and b are both size 1 and orthogonally adjacent:
    //  c c d d     both are forced to 1, one step apart in a row.
    const part = {
      n: 4,
      regionOf: Int32Array.from([0, 1, 2, 2, 3, 3, 2, 2, 4, 4, 5, 5, 4, 4, 5, 5]),
      regions: [] as number[][],
    };
    part.regions = Array.from({ length: 6 }, () => [] as number[]);
    part.regionOf.forEach((r, k) => part.regions[r].push(k));
    expect(hasAdjacentSingletons(part)).toBe(true);
  });

  it('counts a 6x6 board as having room for exactly twelve 2s', () => {
    // a row of 6 holds at most 2 twos, and there are 6 rows
    expect(lineCapacity(6, 1)).toBe(3);
    expect(lineCapacity(6, 2)).toBe(2);
    expect(lineCapacity(6, 5)).toBe(1);
  });

  it('rejects a partition with more size-2+ regions than the board has room for', () => {
    // 6x6 cut into eighteen dominoes: eighteen regions of size >= 2, but a 6x6
    // board holds at most twelve 2s. No numbers written anywhere, and it is
    // already over.
    const map = [
      'aabbcc',
      'ddeeff',
      'gghhii',
      'jjkkll',
      'mmnnoo',
      'ppqqrr',
    ];
    const p = fromMap(map);
    const row = capacityTable(p).find((r) => r.v === 2);
    expect(row).toEqual({ v: 2, demand: 18, capacity: 12 });
    expect(capacityFails(p)).toBe(true);
    expect(countByRegions(p, 1)).toBe(0);
  });

  it('accepts a partition the counting test cannot rule out', () => {
    const map = [
      'aaabb',
      'cccbb',
      'cddde',
      'fddge',
      'ffggg',
    ];
    const p = fromMap(map);
    expect(capacityFails(p)).toBe(false);
    expect(countByRegions(p, 1)).toBeGreaterThan(0);
  });
});

describe('the line rule', () => {
  it('packs a line greedily and optimally', () => {
    expect(maxPacked([0, 1, 2, 3, 4, 5], 1)).toBe(3);
    expect(maxPacked([0, 1, 2, 3, 4, 5], 2)).toBe(2);
    expect(maxPacked([0, 5], 4)).toBe(2);
    expect(maxPacked([0, 4], 4)).toBe(1);
    expect(maxPacked([], 3)).toBe(0);
  });

  it('only counts demand from regions trapped inside the line', () => {
    //  a a b b     row 0 traps regions a and b, so it must hold two 1s and
    //  c c c d     two 2s. Row 1's region c is trapped, d is not.
    const p = fromMap(['aabb', 'cccd', 'eeed', 'ffff']);
    const rows = linesOf(p).slice(0, 4);
    expect(rows[0].demand[1]).toBe(2);
    expect(rows[0].demand[2]).toBe(2);
    expect(rows[1].demand[1]).toBe(1); // c only; d has a foot in row 2
    expect(rows[3].demand[1]).toBe(1);
  });

  it('prunes a cell that cannot be part of a big enough packing', () => {
    // Row 0 traps two 1x3 regions, so it owes two 3s, and a row of 6 has room
    // for exactly two — they have to sit at least four apart. Columns 2 and 3
    // are in no such pair, so neither can hold a 3, and the rule says so with
    // no givens anywhere on the board.
    const p = fromMap(['aaabbb', 'cccccc', 'dddddd', 'eeeeee', 'ffffff', 'gggggg']);
    const b = makeBoard(p);
    expect(propagateLines(b, p)).toBe(true);
    expect(b[2] & bit(3)).toBe(0);
    expect(b[3] & bit(3)).toBe(0);
    for (const k of [0, 1, 4, 5]) expect(b[k] & bit(3)).not.toBe(0);
  });

  it('rules out two horizontal dominoes side by side, whatever else is on the board', () => {
    // The two 2s need a gap of three, which pins them to the outer columns;
    // that leaves the two 1s adjacent, and 1s may not be adjacent. There is no
    // arrangement, so the line rule reports the board dead.
    const p = fromMap(['aabbcc', 'ddeeff', 'gghhii', 'jjkkll', 'mmnnoo', 'ppqqrr']);
    expect(propagateLines(makeBoard(p), p)).toBe(false);
  });

  it('is sound on random boards — never removes a value a solution uses', () => {
    // mode 'any' skips the uniqueness work but still hands back a partition
    // that has at least one solution, which is all this needs.
    for (let i = 0; i < 25; i++) {
      const g = generate(5, rng, { mode: 'any', maxRegion: 4 });
      const b = makeBoard(g.puzzle);
      expect(propagateLines(b, g.puzzle)).toBe(true);
      for (let k = 0; k < 25; k++) expect(b[k] & bit(g.solution[k]), `cell ${k}`).not.toBe(0);
    }
  });
});

describe('propagators are sound', () => {
  // The real test of soundness: take a board with a known solution, run each
  // propagator, and insist the solution's value survived in every cell.
  it('never strikes out a value the solution uses', () => {
    const props = [
      ['region', propagateRegion],
      ['ripple', propagateRipple],
      ['hidden', propagateHidden],
      ['lines', propagateLines],
    ] as const;
    for (let i = 0; i < 25; i++) {
      const g = generate(5, rng, { mode: 'any', maxRegion: 4 });
      const sol = g.solution;
      for (const [name, prop] of props) {
        const b = makeBoard(g.puzzle);
        // seed a few of the solution's own values, then propagate
        for (let k = 0; k < 25; k += 4) b[k] = bit(sol[k]);
        expect(prop(b, g.puzzle), name).toBe(true);
        for (let k = 0; k < 25; k++) expect(b[k] & bit(sol[k]), `${name} cell ${k}`).not.toBe(0);
      }
    }
  });

  it('reaches the same answer no matter which rule set gets there', () => {
    for (let i = 0; i < 30; i++) {
      const g = generate(5, rng, { level: 'lines', maxRegion: 4 });
      for (const rs of RULE_SETS) {
        const b = makeBoard(g.puzzle);
        expect(propagatorFor(rs)(b, g.puzzle)).toBe(true);
        if (!isComplete(b)) continue;
        expect(Array.from(toGrid(b))).toEqual(Array.from(g.solution));
      }
    }
  });

  it('gets strictly stronger up the ladder', () => {
    for (let i = 0; i < 20; i++) {
      const g = generate(6, rng, { level: 'lines' });
      let prev = -1;
      for (const rs of RULE_SETS) {
        const b = makeBoard(g.puzzle);
        expect(propagatorFor(rs)(b, g.puzzle)).toBe(true);
        let total = 0;
        for (let k = 0; k < b.length; k++) total += popcount(b[k]);
        if (prev >= 0) expect(total).toBeLessThanOrEqual(prev);
        prev = total;
      }
    }
  });
});

describe('three counters, one answer', () => {
  it('agrees on random partitions with no givens', () => {
    // Random partitions are mostly dead, which is worth exercising in its own
    // right — "all three counters say zero" is the case a bad propagator would
    // get wrong most often. Live boards come from the generator.
    const boards = [
      ...Array.from({ length: 24 }, (_, i) => {
        const n = i % 2 ? 4 : 5;
        const part = randomPartition(n, rng, 4, 0.2);
        return makePuzzle(n, part.regionOf, new Int32Array(n * n));
      }),
      ...Array.from({ length: 10 }, () => {
        const g = generate(5, rng, { mode: 'any', maxRegion: 4 });
        return makePuzzle(5, g.puzzle.regionOf, new Int32Array(25));
      }),
    ];
    let live = 0;
    let dead = 0;
    boards.forEach((p, i) => {
      const a = countByCells(p, 200);
      expect(countByRegions(p, 200), `regions vs cells on board ${i}`).toBe(a);
      expect(countWithRules(p, 'lines', 200), `rules vs cells on board ${i}`).toBe(a);
      if (a > 0) live++;
      else dead++;
    });
    expect(live).toBeGreaterThan(5);
    expect(dead).toBeGreaterThan(5);
  });

  it('agrees on generated boards, which must have exactly one solution', () => {
    for (let i = 0; i < 12; i++) {
      const g = generate(5, rng, { level: 'lines', maxRegion: 4 });
      expect(countByCells(g.puzzle, 5)).toBe(1);
      expect(countByRegions(g.puzzle, 5)).toBe(1);
      expect(countWithRules(g.puzzle, 'region', 5)).toBe(1);
    }
  });

  it('enumerates every permutation exactly once', () => {
    const perms = permutations([1, 2, 3, 4]);
    expect(perms.length).toBe(24);
    expect(new Set(perms.map((p) => p.join(''))).size).toBe(24);
  });
});

describe('validation', () => {
  const p = fromMap(['aab', 'cab', 'ccb']);

  it('accepts a legal grid', () => {
    const sol = solveOne(p, 'lines');
    expect(sol).not.toBeNull();
    expect(validate(sol as Int32Array, p)).toBe(true);
  });

  it('rejects a grid where a region repeats a value', () => {
    const grid = Int32Array.from([1, 1, 1, 1, 2, 2, 2, 3, 3]);
    expect(validate(grid, p)).toBe(false);
  });

  it('rejects two 1s that are orthogonally adjacent', () => {
    // 1 . 1 in a row is fine for a 1 only if the gap is > 1
    const q = fromMap(['abc', 'ddd', 'eee']);
    expect(validate(Int32Array.from([1, 1, 1, 1, 2, 3, 1, 2, 3]), q)).toBe(false);
    expect(validate(Int32Array.from([1, 1, 1, 2, 3, 1, 1, 2, 3]), q)).toBe(false);
  });

  it('measures distance with the value, not with a constant', () => {
    // Regions are the five rows, so every row is a permutation of 1..5 and the
    // only thing left to violate is the column distance. This grid holds two
    // 1s two rows apart (legal, 2 > 1) and two 3s four rows apart (legal,
    // 4 > 3) — the same gap that is fine for a 1 is illegal for a 3.
    const q = fromMap(['aaaaa', 'bbbbb', 'ccccc', 'ddddd', 'eeeee']);
    const good = [1, 2, 3, 4, 5, 2, 1, 4, 5, 3, 1, 3, 5, 2, 4, 4, 5, 2, 3, 1, 5, 4, 3, 1, 2];
    expect(validate(Int32Array.from(good), q)).toBe(true);

    // the 1s brought one row closer: gap 1, and 1 is not > 1
    const closeOnes = good.slice();
    [closeOnes[5], closeOnes[6]] = [closeOnes[6], closeOnes[5]];
    expect(validate(Int32Array.from(closeOnes), q)).toBe(false);

    // the 3s brought one row closer: gap 3, and 3 is not > 3
    const closeThrees = good.slice();
    [closeThrees[17], closeThrees[18]] = [closeThrees[18], closeThrees[17]];
    expect(validate(Int32Array.from(closeThrees), q)).toBe(false);
  });

  it('rejects an incomplete grid', () => {
    expect(validate(Int32Array.from([1, 2, 1, 0, 0, 0, 0, 0, 0]), p)).toBe(false);
  });
});

describe('the generator', () => {
  it('produces boards with exactly one solution, reachable without guessing', () => {
    for (const n of [5, 6]) {
      const g = generate(n, rng, { level: 'lines', maxRegion: n === 5 ? 4 : 5 });
      expect(validate(g.solution, g.puzzle)).toBe(true);
      expect(findRival(g.puzzle, g.solution)).toBeNull();
      const d = difficultyOf(g.puzzle);
      expect(d).not.toBeNull();
      expect(RULE_SETS.indexOf(d as RuleSet)).toBeLessThanOrEqual(RULE_SETS.indexOf('lines'));
    }
  });

  it('never writes a given on a size-1 region — it would say nothing', () => {
    for (let i = 0; i < 8; i++) {
      const g = generate(6, rng, { level: 'lines' });
      for (let k = 0; k < g.puzzle.givens.length; k++) {
        if (g.puzzle.givens[k]) expect(g.puzzle.regions[g.puzzle.regionOf[k]].length).toBeGreaterThan(1);
      }
    }
  });

  it('leaves no removable given behind', () => {
    // the redundancy sweep's contract: drop any one given and the rule set can
    // no longer finish the board
    for (let i = 0; i < 5; i++) {
      const g = generate(6, rng, { level: 'lines' });
      const cells: number[] = [];
      for (let k = 0; k < g.puzzle.givens.length; k++) if (g.puzzle.givens[k]) cells.push(k);
      for (const victim of cells) {
        const givens = Int32Array.from(g.puzzle.givens);
        givens[victim] = 0;
        const trimmed = makePuzzle(g.puzzle.n, g.puzzle.regionOf, givens);
        const d = difficultyOf(trimmed);
        expect(d === null || RULE_SETS.indexOf(d) > RULE_SETS.indexOf('lines')).toBe(true);
      }
    }
  });

  it('only rejects partitions that really are dead', () => {
    let killed = 0;
    for (let i = 0; i < 150; i++) {
      const part = randomPartition(5, rng, 4, 0.15);
      if (!looksDead(part)) continue;
      killed++;
      const p = makePuzzle(5, part.regionOf, new Int32Array(25));
      expect(countByRegions(p, 1), `partition ${i} was killed but has a solution`).toBe(0);
    }
    expect(killed).toBeGreaterThan(20);
  });
});

describe('serialisation', () => {
  it('round-trips a puzzle', () => {
    const g = generate(6, rng, { level: 'lines' });
    const back = puzzleFromJSON(puzzleToJSON(g.puzzle));
    expect(back.n).toBe(g.puzzle.n);
    expect(Array.from(back.regionOf)).toEqual(Array.from(g.puzzle.regionOf));
    expect(Array.from(back.givens)).toEqual(Array.from(g.puzzle.givens));
    expect(validate(g.solution, back)).toBe(true);
  });

  it('knows the largest value a board can hold', () => {
    expect(maxValue(fromMap(['aab', 'aab', 'ccb']))).toBe(4);
  });

  it('builds each rule set out of the one below it', () => {
    for (let i = 1; i < RULE_SETS.length - 1; i++) {
      const under = stepsFor(RULE_SETS[i - 1]);
      const over = stepsFor(RULE_SETS[i]);
      expect(over.slice(0, under.length)).toEqual(under);
    }
  });
});

describe('the shipped bank', () => {
  it('every board is legal, unique and solvable by the advertised rule set', async () => {
    const bank = (await import('./puzzles.json')).default as unknown as Record<
      string,
      { n: number; regionOf: number[]; givens: [number, number][]; solution: number[]; difficulty: string }[]
    >;
    for (const [size, list] of Object.entries(bank)) {
      expect(list.length).toBeGreaterThan(0);
      for (const e of list) {
        expect(e.n).toBe(Number(size));
        const p = puzzleFromJSON(e);
        const sol = Int32Array.from(e.solution);
        expect(validate(sol, p), `${size} board is not a valid solution`).toBe(true);
        const b = makeBoard(p);
        expect(propagatorFor(e.difficulty as RuleSet)(b, p)).toBe(true);
        expect(isComplete(b), `${size} board not finished by ${e.difficulty}`).toBe(true);
        expect(Array.from(toGrid(b))).toEqual(e.solution);
      }
    }
  });
});
