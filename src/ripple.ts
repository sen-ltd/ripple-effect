// Ripple Effect, also sold as Hakyuu and 波及効果.
//
// The board is cut into regions. A region of size s holds each of 1..s exactly
// once. And the rule the puzzle is named for: if the same value k appears twice
// in one row or one column, the two cells must be more than k apart — a 1 needs
// a gap of at least one cell, a 5 needs at least five.
//
// The interesting move is that **the conflict graph is a function of the value
// being placed**. In Sudoku a row is an all-different clique and stays one no
// matter which digit you are holding. Here a row is a different graph for every
// value: for k the line splits into overlapping windows of width k+1, and the
// graph for k=1 (adjacent cells only) has nothing in common with the graph for
// k=5 (an 11-wide window). One board carries as many line-conflict graphs as it
// has distinct values, and a propagator that only knows about "the row" cannot
// express any of them.
//
// The second thing worth knowing before writing any code: the region partition
// is already a constraint, before a single given is written. A region of size 1
// is a cell whose value has been decided for you, and two size-1 regions sitting
// orthogonally adjacent are two 1s at distance 1 — an unsatisfiable board that
// contains no numbers at all.
//
// The third thing is a correction to the first draft of this file, which said:
// every counting argument here is region-scoped, because a region *must* hold
// each of 1..s while a row promises nothing at all. The first half is right and
// the second is wrong, and the partition is what makes it wrong. A region that
// lies entirely inside one row promises that row a 1, and a 2, and so on up to
// its size — and a row of width n has room for only ceil(n/(v+1)) copies of v.
// Demand from the trapped regions against capacity from the ripple rule is a
// line-scoped counting argument, and it is the strongest single thing in this
// solver. See `propagateLines`.

export const EMPTY = 0;

/** A cell's domain is a bitmask: bit v set means value v is still possible. */
export type Domains = Int32Array;

export interface Puzzle {
  n: number;
  /** cell -> region index */
  regionOf: Int32Array;
  /** region index -> its cells */
  regions: number[][];
  /** cell -> given value, or 0 */
  givens: Int32Array;
}

export type RuleSet = 'region' | 'ripple' | 'hidden' | 'lines' | 'probe';
export const RULE_SETS: RuleSet[] = ['region', 'ripple', 'hidden', 'lines', 'probe'];

// ---------------------------------------------------------------------------
// geometry
// ---------------------------------------------------------------------------

export const rowOf = (k: number, n: number): number => (k / n) | 0;
export const colOf = (k: number, n: number): number => k % n;

export function neighbours(k: number, n: number): number[] {
  const r = rowOf(k, n);
  const c = colOf(k, n);
  const out: number[] = [];
  if (r > 0) out.push(k - n);
  if (r < n - 1) out.push(k + n);
  if (c > 0) out.push(k - 1);
  if (c < n - 1) out.push(k + 1);
  return out;
}

/**
 * Every cell that a value `v` placed at `k` would forbid: the v cells either
 * side of it along the row, and the v cells either side along the column.
 *
 * This is the whole ripple rule, and note that it takes `v` as an argument.
 * There is no such thing as "the cells k conflicts with" — only "the cells k
 * conflicts with when it holds a 4".
 */
export function rippleReach(k: number, v: number, n: number): number[] {
  const r = rowOf(k, n);
  const c = colOf(k, n);
  const out: number[] = [];
  for (let d = 1; d <= v; d++) {
    if (c - d >= 0) out.push(k - d);
    if (c + d < n) out.push(k + d);
    if (r - d >= 0) out.push(k - d * n);
    if (r + d < n) out.push(k + d * n);
  }
  return out;
}

// ---------------------------------------------------------------------------
// bitmask helpers
// ---------------------------------------------------------------------------

export const bit = (v: number): number => 1 << v;

export function popcount(x: number): number {
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

/** The single value in a singleton domain, or 0 if the domain is not one. */
export function only(mask: number): number {
  if (mask === 0 || (mask & (mask - 1)) !== 0) return 0;
  return 31 - Math.clz32(mask);
}

export function valuesOf(mask: number): number[] {
  const out: number[] = [];
  for (let v = 1; v <= 31; v++) if (mask & bit(v)) out.push(v);
  return out;
}

// ---------------------------------------------------------------------------
// puzzle construction
// ---------------------------------------------------------------------------

export function makePuzzle(n: number, regionOf: ArrayLike<number>, givens: ArrayLike<number>): Puzzle {
  const ro = Int32Array.from(regionOf);
  const count = ro.length ? Math.max(...ro) + 1 : 0;
  const regions: number[][] = Array.from({ length: count }, () => []);
  for (let k = 0; k < ro.length; k++) regions[ro[k]].push(k);
  return { n, regionOf: ro, regions, givens: Int32Array.from(givens) };
}

export const regionSize = (p: Puzzle, k: number): number => p.regions[p.regionOf[k]].length;

/** The largest value that can appear anywhere on this board. */
export function maxValue(p: Puzzle): number {
  let m = 0;
  for (const r of p.regions) m = Math.max(m, r.length);
  return m;
}

/**
 * A fresh board. A cell's domain starts as 1..(size of its region), which is
 * already the whole of rule one, and a given collapses it to a singleton.
 */
export function makeBoard(p: Puzzle): Domains {
  const d = new Int32Array(p.n * p.n);
  for (let k = 0; k < d.length; k++) {
    const s = regionSize(p, k);
    let mask = 0;
    for (let v = 1; v <= s; v++) mask |= bit(v);
    d[k] = p.givens[k] ? bit(p.givens[k]) : mask;
  }
  return d;
}

export function countDecided(b: Domains): number {
  let c = 0;
  for (let k = 0; k < b.length; k++) if (only(b[k])) c++;
  return c;
}

export function isComplete(b: Domains): boolean {
  for (let k = 0; k < b.length; k++) if (!only(b[k])) return false;
  return true;
}

/** Singleton domains as plain values; 0 where the cell is still open. */
export function toGrid(b: Domains): Int32Array {
  const g = new Int32Array(b.length);
  for (let k = 0; k < b.length; k++) g[k] = only(b[k]);
  return g;
}

// ---------------------------------------------------------------------------
// propagators
//
// Every one is sound: it only ever removes a value that appears in no solution
// consistent with the domains it was handed. That is what makes "finished
// without search" a uniqueness certificate rather than a guess that worked.
// ---------------------------------------------------------------------------

export type Propagator = (b: Domains, p: Puzzle) => boolean;

function strike(b: Domains, k: number, v: number): boolean {
  if ((b[k] & bit(v)) === 0) return true;
  b[k] &= ~bit(v);
  return b[k] !== 0;
}

/**
 * Rule one, the local half: a region of size s holds 1..s exactly once, so a
 * decided cell takes its value away from the rest of its region.
 */
export function propagateRegion(b: Domains, p: Puzzle): boolean {
  for (const cells of p.regions) {
    for (const k of cells) {
      const v = only(b[k]);
      if (!v) continue;
      for (const m of cells) {
        if (m !== k && !strike(b, m, v)) return false;
      }
    }
  }
  return true;
}

/**
 * The ripple. A decided cell holding v erases v from every cell within v steps
 * of it along the row and the column — a different set of cells for every
 * value, which is the whole character of this puzzle.
 */
export function propagateRipple(b: Domains, p: Puzzle): boolean {
  const { n } = p;
  for (let k = 0; k < b.length; k++) {
    const v = only(b[k]);
    if (!v) continue;
    for (const m of rippleReach(k, v, n)) {
      if (!strike(b, m, v)) return false;
    }
  }
  return true;
}

/**
 * Hidden singles, and note where they can and cannot live. A region *must*
 * contain every value in 1..s, so "only one cell in this region can still take
 * a 3" pins that cell. A row promises nothing of the sort — a row of a Ripple
 * Effect board need not contain a 3 at all — so there is no line-scoped version
 * of this rule. Every counting argument on this board is region-scoped and
 * every long-range argument is line-scoped, and the two never coincide.
 */
export function propagateHidden(b: Domains, p: Puzzle): boolean {
  for (const cells of p.regions) {
    const s = cells.length;
    for (let v = 1; v <= s; v++) {
      let seat = -1;
      let count = 0;
      for (const k of cells) {
        if (b[k] & bit(v)) {
          seat = k;
          count++;
          if (count > 1) break;
        }
      }
      if (count === 0) return false;
      if (count === 1 && !only(b[seat])) b[seat] = bit(v);
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// the line-capacity rule
// ---------------------------------------------------------------------------

export interface Line {
  /** the line's cells, in order along the line */
  cells: number[];
  /** demand[v] = how many regions trapped inside this line must place a v here */
  demand: number[];
}

/**
 * How many copies of `v` fit in a line of `len` cells: equal values need their
 * positions to differ by more than v, so the tightest packing is every (v+1)th
 * cell.
 */
export const lineCapacity = (len: number, v: number): number => Math.floor((len - 1) / (v + 1)) + 1;

/**
 * The largest number of the given positions that can all hold `v` at once.
 * Positions arrive sorted; taking the leftmost compatible one every time is
 * optimal, the usual interval-scheduling argument.
 */
export function maxPacked(positions: number[], v: number): number {
  let count = 0;
  let last = -Infinity;
  for (const x of positions) {
    if (x - last > v) {
      count++;
      last = x;
    }
  }
  return count;
}

export interface CapacityRow {
  v: number;
  /** regions that must place a v somewhere */
  demand: number;
  /** the most v's the whole board can hold */
  capacity: number;
}

/**
 * The same demand-against-capacity argument, taken global.
 *
 * Every region of size >= v spends exactly one v, and those regions are
 * disjoint, so the board must hold at least that many v's. On the supply side
 * each of the n rows holds at most ceil(n/(v+1)) of them — the ripple rule
 * again — and that is the only thing stopping them, because two v's in
 * different rows *and* different columns never conflict at all.
 *
 * The result is a counting test on the region partition alone, with no numbers
 * written anywhere, and it is the reason so many random partitions are dead on
 * arrival: cut a 6x6 board into thirteen regions of size 2 or more and it is
 * over, because a 6x6 board has room for only twelve 2's.
 */
export function capacityTable(p: Puzzle): CapacityRow[] {
  const top = maxValue(p);
  const out: CapacityRow[] = [];
  for (let v = 1; v <= top; v++) {
    let demand = 0;
    for (const r of p.regions) if (r.length >= v) demand++;
    out.push({ v, demand, capacity: p.n * lineCapacity(p.n, v) });
  }
  return out;
}

export function capacityFails(p: Puzzle): boolean {
  return capacityTable(p).some((r) => r.demand > r.capacity);
}

const LINE_CACHE = new WeakMap<Puzzle, Line[]>();

export function linesOf(p: Puzzle): Line[] {
  const cached = LINE_CACHE.get(p);
  if (cached) return cached;
  const { n } = p;
  const top = maxValue(p);
  const out: Line[] = [];

  const build = (cells: number[]): Line => {
    const inLine = new Set(cells);
    const demand = new Array(top + 2).fill(0);
    const counted = new Set<number>();
    for (const k of cells) {
      const id = p.regionOf[k];
      if (counted.has(id)) continue;
      counted.add(id);
      const cs = p.regions[id];
      // Only a region wholly inside this line is forced to spend all its
      // values here. A region with a foot outside promises nothing.
      if (!cs.every((c) => inLine.has(c))) continue;
      for (let v = 1; v <= cs.length; v++) demand[v]++;
    }
    return { cells, demand };
  };

  for (let r = 0; r < n; r++) out.push(build(Array.from({ length: n }, (_, c) => r * n + c)));
  for (let c = 0; c < n; c++) out.push(build(Array.from({ length: n }, (_, r) => r * n + c)));

  LINE_CACHE.set(p, out);
  return out;
}

/**
 * Demand against capacity, per line and per value.
 *
 * The demand side comes from the partition: every region trapped inside this
 * line must place its 1, its 2, ... somewhere in the line, and those regions are
 * disjoint, so the demands add. The capacity side comes from the ripple rule:
 * only so many v's fit in n cells. When the two meet exactly, the placement is
 * pinned tightly enough to prune — a cell that cannot be part of any packing
 * large enough to meet the demand cannot hold v.
 *
 * This is the rule the first draft of this solver did not have, on the grounds
 * that lines make no promises. They do, once the partition traps a region.
 */
export function propagateLines(b: Domains, p: Puzzle): boolean {
  const top = maxValue(p);
  for (const line of linesOf(p)) {
    const len = line.cells.length;
    for (let v = 1; v <= top; v++) {
      const need = line.demand[v] ?? 0;
      if (need === 0) continue;
      if (need > lineCapacity(len, v)) return false;

      const spots: number[] = [];
      for (let i = 0; i < len; i++) if (b[line.cells[i]] & bit(v)) spots.push(i);
      if (maxPacked(spots, v) < need) return false;

      for (const i of spots) {
        // Force this cell to v and see whether the line can still meet its
        // demand: the packing splits into what fits strictly left of i and what
        // fits strictly right, plus i itself.
        let best = 1;
        const left: number[] = [];
        const right: number[] = [];
        for (const j of spots) {
          if (i - j > v) left.push(j);
          else if (j - i > v) right.push(j);
        }
        best += maxPacked(left, v) + maxPacked(right, v);
        if (best < need && !strike(b, line.cells[i], v)) return false;
      }
    }
  }
  return true;
}

function fixpoint(b: Domains, p: Puzzle, steps: Propagator[]): boolean {
  for (;;) {
    let before = 0;
    for (let k = 0; k < b.length; k++) before += popcount(b[k]);
    for (const s of steps) if (!s(b, p)) return false;
    let after = 0;
    for (let k = 0; k < b.length; k++) after += popcount(b[k]);
    if (after === before) return true;
  }
}

/** Singleton consistency: assume a value, propagate, watch the board die. */
function probe(b: Domains, p: Puzzle, steps: Propagator[]): boolean {
  if (!fixpoint(b, p, steps)) return false;
  for (;;) {
    let changed = false;
    for (let k = 0; k < b.length; k++) {
      if (only(b[k])) continue;
      for (const v of valuesOf(b[k])) {
        const t = b.slice();
        t[k] = bit(v);
        if (fixpoint(t, p, steps)) continue;
        if (!strike(b, k, v)) return false;
        if (!fixpoint(b, p, steps)) return false;
        changed = true;
      }
    }
    if (!changed) return true;
  }
}

export function stepsFor(rules: RuleSet): Propagator[] {
  const region = [propagateRegion];
  if (rules === 'region') return region;
  const ripple = [...region, propagateRipple];
  if (rules === 'ripple') return ripple;
  const hidden = [...ripple, propagateHidden];
  if (rules === 'hidden') return hidden;
  return [...hidden, propagateLines];
}

export function propagatorFor(rules: RuleSet): Propagator {
  const steps = stepsFor(rules);
  if (rules === 'probe') return (b, p) => probe(b, p, steps);
  return (b, p) => fixpoint(b, p, steps);
}

// ---------------------------------------------------------------------------
// validation — shares nothing with the propagators
// ---------------------------------------------------------------------------

export function validate(grid: ArrayLike<number>, p: Puzzle): boolean {
  const { n } = p;
  for (let k = 0; k < grid.length; k++) if (!grid[k]) return false;
  for (let k = 0; k < grid.length; k++) {
    if (p.givens[k] && grid[k] !== p.givens[k]) return false;
  }

  for (const cells of p.regions) {
    const seen = new Set<number>();
    for (const k of cells) {
      if (grid[k] < 1 || grid[k] > cells.length) return false;
      if (seen.has(grid[k])) return false;
      seen.add(grid[k]);
    }
  }

  // Two equal values in a line must be more than that value apart. Checked by
  // brute force over every ordered pair in every row and column, deliberately
  // ignoring the rippleReach helper the propagators use.
  for (let r = 0; r < n; r++) {
    for (let c1 = 0; c1 < n; c1++) {
      for (let c2 = c1 + 1; c2 < n; c2++) {
        const a = grid[r * n + c1];
        if (a === grid[r * n + c2] && c2 - c1 <= a) return false;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    for (let r1 = 0; r1 < n; r1++) {
      for (let r2 = r1 + 1; r2 < n; r2++) {
        const a = grid[r1 * n + c];
        if (a === grid[r2 * n + c] && r2 - r1 <= a) return false;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// brute force, twice, from opposite ends
//
// Counter A walks the *cells* in row-major order, trying every value a cell
// could hold. Counter B walks the *regions*, handing each one a permutation of
// 1..s at a time. They agree on the geometry helpers and on nothing else, and
// any propagator bug shows up as a disagreement with the propagation-backed
// counter below.
// ---------------------------------------------------------------------------

/** Counter A: assign cells, check against what is already placed. */
export function countByCells(p: Puzzle, cap = 100000): number {
  const { n } = p;
  const total = n * n;
  const grid = new Int32Array(total);
  let found = 0;

  const fits = (k: number, v: number): boolean => {
    for (const m of p.regions[p.regionOf[k]]) if (m !== k && grid[m] === v) return false;
    for (const m of rippleReach(k, v, n)) if (grid[m] === v) return false;
    return true;
  };

  const rec = (k: number): void => {
    if (found >= cap) return;
    if (k === total) {
      if (validate(grid, p)) found++;
      return;
    }
    const s = p.regions[p.regionOf[k]].length;
    const given = p.givens[k];
    for (let v = 1; v <= s; v++) {
      if (given && v !== given) continue;
      if (!fits(k, v)) continue;
      grid[k] = v;
      rec(k + 1);
      grid[k] = 0;
      if (found >= cap) return;
    }
  };

  rec(0);
  return found;
}

export function permutations(xs: number[]): number[][] {
  if (xs.length <= 1) return [xs.slice()];
  const out: number[][] = [];
  for (let i = 0; i < xs.length; i++) {
    const rest = xs.slice(0, i).concat(xs.slice(i + 1));
    for (const tail of permutations(rest)) out.push([xs[i], ...tail]);
  }
  return out;
}

/** Counter B: hand each region a permutation of 1..s, then check the lines. */
export function countByRegions(p: Puzzle, cap = 100000): number {
  const { n } = p;
  const grid = new Int32Array(n * n);
  const order = p.regions.map((_, i) => i).sort((a, b) => p.regions[a].length - p.regions[b].length);
  let found = 0;

  const lineOk = (k: number, v: number): boolean => {
    for (const m of rippleReach(k, v, n)) if (grid[m] === v) return false;
    return true;
  };

  const rec = (i: number): void => {
    if (found >= cap) return;
    if (i === order.length) {
      if (validate(grid, p)) found++;
      return;
    }
    const cells = p.regions[order[i]];
    const perms = permutations(Array.from({ length: cells.length }, (_, j) => j + 1));
    outer: for (const perm of perms) {
      for (let j = 0; j < cells.length; j++) {
        if (p.givens[cells[j]] && p.givens[cells[j]] !== perm[j]) continue outer;
      }
      for (let j = 0; j < cells.length; j++) {
        if (!lineOk(cells[j], perm[j])) {
          for (let u = 0; u < j; u++) grid[cells[u]] = 0;
          continue outer;
        }
        grid[cells[j]] = perm[j];
      }
      rec(i + 1);
      for (const c of cells) grid[c] = 0;
      if (found >= cap) return;
    }
  };

  rec(0);
  return found;
}

/** Propagation plus search. Fast enough for the generator's inner loop. */
export function countWithRules(p: Puzzle, rules: RuleSet = 'hidden', cap = 8): number {
  const prop = propagatorFor(rules);
  let found = 0;

  const rec = (b: Domains): void => {
    if (found >= cap) return;
    const t = b.slice();
    if (!prop(t, p)) return;
    let pick = -1;
    let best = 99;
    for (let k = 0; k < t.length; k++) {
      const c = popcount(t[k]);
      if (c > 1 && c < best) {
        best = c;
        pick = k;
        if (c === 2) break;
      }
    }
    if (pick < 0) {
      if (validate(toGrid(t), p)) found++;
      return;
    }
    for (const v of valuesOf(t[pick])) {
      const next = t.slice();
      next[pick] = bit(v);
      rec(next);
      if (found >= cap) return;
    }
  };

  rec(makeBoard(p));
  return found;
}

/** One full solution, or null. Used to fill a fresh region partition. */
export function solveOne(p: Puzzle, rules: RuleSet = 'hidden'): Int32Array | null {
  const prop = propagatorFor(rules);
  let result: Int32Array | null = null;

  const rec = (b: Domains): void => {
    if (result) return;
    const t = b.slice();
    if (!prop(t, p)) return;
    let pick = -1;
    let best = 99;
    for (let k = 0; k < t.length; k++) {
      const c = popcount(t[k]);
      if (c > 1 && c < best) {
        best = c;
        pick = k;
        if (c === 2) break;
      }
    }
    if (pick < 0) {
      const g = toGrid(t);
      if (validate(g, p)) result = g;
      return;
    }
    for (const v of valuesOf(t[pick])) {
      const next = t.slice();
      next[pick] = bit(v);
      rec(next);
      if (result) return;
    }
  };

  rec(makeBoard(p));
  return result;
}

/**
 * One solution that differs from `intended`, or null if there is none.
 *
 * Uses the strongest rule set on purpose: proving that *no* rival exists is the
 * expensive direction, and a weaker propagator leaves cells open that the
 * search then has to branch on.
 */
export function findRival(p: Puzzle, intended: ArrayLike<number>, rules: RuleSet = 'probe'): Int32Array | null {
  const prop = propagatorFor(rules);
  let result: Int32Array | null = null;

  const rec = (b: Domains): void => {
    if (result) return;
    const t = b.slice();
    if (!prop(t, p)) return;
    let pick = -1;
    let best = 99;
    for (let k = 0; k < t.length; k++) {
      const c = popcount(t[k]);
      if (c > 1 && c < best) {
        best = c;
        pick = k;
        if (c === 2) break;
      }
    }
    if (pick < 0) {
      const g = toGrid(t);
      if (!validate(g, p)) return;
      for (let k = 0; k < g.length; k++) {
        if (g[k] !== intended[k]) {
          result = g;
          return;
        }
      }
      return;
    }
    for (const v of valuesOf(t[pick])) {
      const next = t.slice();
      next[pick] = bit(v);
      rec(next);
      if (result) return;
    }
  };

  rec(makeBoard(p));
  return result;
}

// ---------------------------------------------------------------------------
// rng
// ---------------------------------------------------------------------------

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(xs: T[], rng: () => number): T[] {
  const out = xs.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
