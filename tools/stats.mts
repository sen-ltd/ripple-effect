// Every number quoted in the README, the demo page and the articles. All of it
// measured. Run with: npm run stats
//
// Sections:
//   1. the conflict graph is a function of the value
//   2. partition mortality, and which cheap test explains it
//   3. the prefilter, timed
//   4. rule-set reach, on boards generated with NO uniqueness filter
//   5. what each propagator is worth (ablation)
//   6. the line rule, measured where it does not help
//   7. the redundancy sweep
//   8. the shipped banks

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  Domains,
  Propagator,
  Puzzle,
  RULE_SETS,
  capacityFails,
  capacityTable,
  lineCapacity,
  makeBoard,
  makePuzzle,
  mulberry32,
  popcount,
  propagateHidden,
  propagateLines,
  propagateRegion,
  propagateRipple,
  propagatorFor,
  rippleReach,
  solveOne,
} from '../src/ripple';
import {
  defaultMaxRegion,
  generate,
  hasAdjacentSingletons,
  looksDead,
  puzzleFromJSON,
  randomPartition,
} from '../src/generate';

const pct = (a: number, b: number): string => (b === 0 ? 'n/a' : `${Math.round((a / b) * 100)}%`);
const rng = mulberry32(20260806);

const openValues = (b: Domains): number => {
  let t = 0;
  for (let k = 0; k < b.length; k++) t += popcount(b[k]);
  return t;
};

console.log('== 1. the conflict graph is a function of the value ==');
console.log('   (mean cells a single placed v forbids, on an n x n board, and');
console.log('    how many v s the whole board can hold at once)');
for (const n of [6, 8, 10]) {
  const parts: string[] = [];
  for (let v = 1; v <= 5; v++) {
    let deg = 0;
    for (let k = 0; k < n * n; k++) deg += rippleReach(k, v, n).length;
    parts.push(`v=${v}: deg ${(deg / (n * n)).toFixed(1)}, room for ${n * lineCapacity(n, v)}`);
  }
  console.log(`  ${n}x${n}: ${parts.join(' | ')}`);
}

console.log('\n== 2. partition mortality, before a single number is written ==');
console.log('   dead = no solution at all; the three cheap tests are static, the');
console.log('   solver is the ground truth');
for (const n of [6, 8, 10]) {
  for (const sc of n === 10 ? [0.12] : [0.05, 0.12, 0.25, 0.4]) {
    const N = n === 10 ? 40 : 60;
    let dead = 0;
    let byAdj = 0;
    let byCap = 0;
    let byLines = 0;
    let byAny = 0;
    let falsePositives = 0;
    for (let i = 0; i < N; i++) {
      const part = randomPartition(n, rng, defaultMaxRegion(n), sc);
      const p = makePuzzle(n, part.regionOf, new Int32Array(n * n));
      const adj = hasAdjacentSingletons(part);
      const cap = capacityFails(p);
      const lin = !propagateLines(makeBoard(p), p);
      const alive = solveOne(p, 'lines') !== null;
      if (alive) {
        if (adj || cap || lin) falsePositives++;
        continue;
      }
      dead++;
      if (adj) byAdj++;
      if (cap) byCap++;
      if (lin) byLines++;
      if (adj || cap || lin) byAny++;
    }
    console.log(
      `  ${n}x${n} singletons=${sc}: dead ${dead}/${N} (${pct(dead, N)}) · ` +
        `adjacent-singleton ${pct(byAdj, dead)} · board capacity ${pct(byCap, dead)} · ` +
        `line rule ${pct(byLines, dead)} · any of them ${pct(byAny, dead)} · wrongly killed ${falsePositives}`,
    );
  }
}

console.log('\n== 3. the prefilter, timed ==');
console.log('   5 trials per size, order alternated to cancel warm-up, median');
console.log('   reported. A single shot of this measurement is pure noise — the');
console.log('   first version of it read 0.4x and 2.4x on two consecutive runs.');
{
  const median = (xs: number[]): number => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

  const findLive = (n: number, want: number, usePrefilter: boolean): { ms: number; tried: number } => {
    const local = mulberry32(99 + n);
    let live = 0;
    let tried = 0;
    const t0 = Date.now();
    while (live < want) {
      tried++;
      const part = randomPartition(n, local, defaultMaxRegion(n), 0.12);
      if (usePrefilter && looksDead(part)) continue;
      const p = makePuzzle(n, part.regionOf, new Int32Array(n * n));
      if (solveOne(p, 'lines')) live++;
    }
    return { ms: Date.now() - t0, tried };
  };

  for (const n of [6, 8]) {
    const want = n === 6 ? 40 : 20;
    const off: number[] = [];
    const on: number[] = [];
    let tried = 0;
    for (let t = 0; t < 5; t++) {
      if (t % 2 === 0) {
        off.push(findLive(n, want, false).ms);
        const r = findLive(n, want, true);
        on.push(r.ms);
        tried = r.tried;
      } else {
        on.push(findLive(n, want, true).ms);
        off.push(findLive(n, want, false).ms);
      }
    }
    console.log(
      `  ${n}x${n} (${want} live partitions out of ${tried} drawn): solver only ${median(off)}ms, ` +
        `with prefilter ${median(on)}ms (${(median(off) / Math.max(median(on), 1)).toFixed(2)}x)`,
    );
  }
}

console.log('\n== 4. rule-set reach on boards with NO uniqueness filter ==');
console.log('   (same given count as the shipped banks, but never filtered for');
console.log('    solvability, so the last column is not circular)');
const REALISTIC: Record<number, number> = { 6: 5, 8: 11, 10: 15 };
for (const n of [6, 8]) {
  const N = n === 6 ? 40 : 25;
  const settled: Record<string, number> = {};
  const finished: Record<string, number> = {};
  for (const rs of RULE_SETS) {
    settled[rs] = 0;
    finished[rs] = 0;
  }
  let openAtStart = 0;
  for (let i = 0; i < N; i++) {
    const g = generate(n, rng, { mode: 'any', seedGivens: REALISTIC[n] });
    const start = makeBoard(g.puzzle);
    const base = openValues(start) - n * n; // surplus values that must be eliminated
    openAtStart += base;
    for (const rs of RULE_SETS) {
      const b = makeBoard(g.puzzle);
      if (!propagatorFor(rs)(b, g.puzzle)) continue;
      settled[rs] += base - (openValues(b) - n * n);
      if (openValues(b) === n * n) finished[rs]++;
    }
  }
  console.log(
    `  ${n}x${n} (N=${N}): ` +
      RULE_SETS.map((rs) => `${rs} ${pct(settled[rs], openAtStart)}/${pct(finished[rs], N)}`).join('  '),
  );
}

console.log('\n== 5. ablation: drop one propagator from the strongest fixpoint ==');
{
  const N = 30;
  const boards = Array.from({ length: N }, () => generate(6, rng, { level: 'lines' }));
  const all: [string, Propagator][] = [
    ['region', propagateRegion],
    ['ripple', propagateRipple],
    ['hidden', propagateHidden],
    ['lines', propagateLines],
  ];
  const runFix = (steps: Propagator[], p: Puzzle): Domains => {
    const b = makeBoard(p);
    for (let round = 0; round < 80; round++) {
      const before = openValues(b);
      let ok = true;
      for (const s of steps) if (!s(b, p)) ok = false;
      if (!ok || openValues(b) === before) break;
    }
    return b;
  };
  for (const drop of ['nothing', ...all.map(([nm]) => nm)]) {
    const steps = all.filter(([nm]) => nm !== drop).map(([, f]) => f);
    let settled = 0;
    let base = 0;
    let done = 0;
    for (const g of boards) {
      const start = openValues(makeBoard(g.puzzle)) - 36;
      const b = runFix(steps, g.puzzle);
      base += start;
      settled += start - (openValues(b) - 36);
      if (openValues(b) === 36) done++;
    }
    console.log(
      `  drop ${drop.padEnd(8)}: ${pct(settled, base)} of the open values eliminated, ${done}/${N} boards finished`,
    );
  }
}

console.log('\n== 6. the line rule adds nothing once a board carries givens ==');
{
  const N = 40;
  let onlyHidden = 0;
  let alsoLines = 0;
  let base = 0;
  for (let i = 0; i < N; i++) {
    const g = generate(6, rng, { level: 'lines' });
    const start = openValues(makeBoard(g.puzzle)) - 36;
    base += start;
    const a = makeBoard(g.puzzle);
    propagatorFor('hidden')(a, g.puzzle);
    const b = makeBoard(g.puzzle);
    propagatorFor('lines')(b, g.puzzle);
    onlyHidden += start - (openValues(a) - 36);
    alsoLines += start - (openValues(b) - 36);
  }
  console.log(`  on solvable 6x6 boards: hidden ${pct(onlyHidden, base)}, +lines ${pct(alsoLines, base)}`);
  console.log('  on a bare skeleton it is the only domain-aware test of the three,');
  console.log('  and section 2 is where it earns its keep.');
}

console.log('\n== 7. the redundancy sweep ==');
// 6 and 8 only. A 10x10 rival search is occasionally pathological — singleton
// consistency on a hundred cells with seven values each — and section 8 already
// reports the same before/after numbers for the shipped 10x10 boards.
for (const n of [6, 8]) {
  const N = 15;
  let before = 0;
  let after = 0;
  for (let i = 0; i < N; i++) {
    const g = generate(n, rng, { level: 'lines' });
    before += g.givensBeforePrune;
    let kept = 0;
    for (let k = 0; k < n * n; k++) if (g.puzzle.givens[k]) kept++;
    after += kept;
  }
  console.log(
    `  ${n}x${n} (N=${N}): ${(before / N).toFixed(1)} givens after the walk -> ` +
      `${(after / N).toFixed(1)} after the sweep (${pct(before - after, before)} removed)`,
  );
}

console.log('\n== 8. the shipped banks ==');
{
  const here = dirname(fileURLToPath(import.meta.url));
  const bank = JSON.parse(readFileSync(join(here, '../src/puzzles.json'), 'utf8'));
  for (const size of Object.keys(bank)) {
    const list = bank[size];
    const givens = list.map((e: { givens: unknown[] }) => e.givens.length);
    const pre = list.map((e: { givensBeforePrune: number }) => e.givensBeforePrune);
    const diffs: Record<string, number> = {};
    let regions = 0;
    let singles = 0;
    let biggest = 0;
    for (const e of list) {
      diffs[e.difficulty] = (diffs[e.difficulty] ?? 0) + 1;
      const p: Puzzle = puzzleFromJSON(e);
      regions += p.regions.length;
      for (const r of p.regions) {
        if (r.length === 1) singles++;
        biggest = Math.max(biggest, r.length);
      }
      if (capacityFails(p)) console.log('  !! a shipped board fails the capacity test');
    }
    const avg = (xs: number[]) => (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1);
    console.log(
      `  ${size}x${size} (${list.length} boards): ${(regions / list.length).toFixed(1)} regions ` +
        `(${(singles / list.length).toFixed(1)} of size 1, largest ${biggest}), givens ` +
        `${Math.min(...givens)}-${Math.max(...givens)} (mean ${avg(givens)}, from ${avg(pre)} before the ` +
        `sweep), difficulty ${JSON.stringify(diffs)}`,
    );
  }
  const sample = puzzleFromJSON(bank['6'][0]);
  console.log('  capacity table of one shipped 6x6 board:');
  for (const row of capacityTable(sample)) {
    console.log(`    v=${row.v}: ${row.demand} regions need one, board holds ${row.capacity}`);
  }
}
