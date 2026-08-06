# ripple-effect

**Ripple Effect** (also sold as Hakyuu and 波及効果) with **five rule sets**
inside.

Every outlined region of *s* cells holds **1 to s**, each exactly once. And the
rule it is named for: if the same value *k* shows up twice in one row or one
column, the two cells must be **more than k apart** — a 1 needs one clear cell
between them, a 5 needs five.

![Ripple Effect](assets/screenshot.png)

**Live demo:** https://sen.ltd/portfolio/ripple-effect/

## A row is not one graph, it is one graph per value

In Sudoku a row is an all-different clique, and it stays that clique no matter
which digit you are holding. Here the row splits into overlapping windows of
width *k*+1, and **the window depends on *k***. The conflict graph for 1s is the
grid's own adjacency graph; the graph for 5s is eleven cells wide. One board
carries as many line-conflict graphs as it has distinct values, and a propagator
that only knows about *the row* cannot express any of them.

Measured, on an empty board — the mean number of cells a single placed *v*
forbids, and how many *v*'s the whole board can hold at once:

| board | v=1 | v=2 | v=3 | v=4 | v=5 |
|---|---|---|---|---|---|
| 6×6 | deg 3.3, room 18 | deg 6.0, room 12 | deg 8.0, room 12 | deg 9.3, room 12 | deg 10.0, room 6 |
| 8×8 | deg 3.5, room 32 | deg 6.5, room 24 | deg 9.0, room 16 | deg 11.0, room 16 | deg 12.5, room 16 |
| 10×10 | deg 3.6, room 50 | deg 6.8, room 40 | deg 9.6, room 30 | deg 12.0, room 20 | deg 14.0, room 20 |

The two columns pull in opposite directions, and that tension is the whole
puzzle. A big value reaches further but appears rarely — only regions of size
*v* or more ever hold a *v*. A 1 barely reaches at all but **every** region owns
one.

## The partition is already the puzzle

Before a single number is written, a region partition can be unsatisfiable.

The smallest example is two size-1 regions sitting side by side: both are forced
1s, one step apart, and 1s need a gap.

The counting version does far more damage. Every region of size *v* or more must
spend exactly one *v*, and those regions are disjoint, so the board must hold at
least that many *v*'s. On the supply side each row holds at most ⌈n/(v+1)⌉ of
them. Cut a 6×6 board into eighteen dominoes and it is over — **eighteen regions
want a 2 and the board has room for twelve** — with nothing written anywhere.

The same argument line by line is the `lines` propagator: demand from the regions
trapped inside a line, capacity from the ripple rule, and a cell that cannot be
part of a packing large enough to meet the demand cannot hold that value.

How often does a random partition survive all this? The solver is the ground
truth; the three tests above are static and cheap. Share of dead partitions each
one explains:

| board | size-1 share | dead | adjacent singletons | board capacity | line rule | any of them |
|---|---|---|---|---|---|---|
| 6×6 | 5% | 85% | 31% | 0% | 8% | 33% |
| 6×6 | 12% | 87% | 56% | 0% | 13% | 62% |
| 6×6 | 25% | 100% | 90% | 10% | 48% | 93% |
| 6×6 | 40% | 100% | 98% | 32% | 67% | 98% |
| 8×8 | 12% | 88% | 66% | 0% | 4% | 66% |
| 8×8 | 40% | 100% | 100% | 10% | 60% | 100% |
| 10×10 | 12% | 93% | 84% | 0% | 0% | 84% |

Across every row, the cheap tests **never once killed a partition that had a
solution**.

## The prefilter that made things slower

Given all that, skipping the solver on partitions that are obviously hopeless
looks like free speed. It is not. Median of 5 trials, order alternated to cancel
warm-up:

| board | live / drawn | solver only | with prefilter | speedup |
|---|---|---|---|---|
| 6×6 | 40 / 396 | 35 ms | 44 ms | 0.80× |
| 8×8 | 20 / 312 | 753 ms | 760 ms | 0.99× |

Slower at 6×6, indistinguishable at 8×8. A dead partition dies for reasons the
ordinary propagators hit within a couple of rounds, so the solver already refutes
it almost immediately — there is no expensive search to skip, while the "cheap"
test pays to rebuild the line structures for every candidate.

The first version of this measurement took one sample per configuration and read
**0.4× and 2.4× on two consecutive runs**, which is why it now takes five and
reports a median. `looksDead` stays in the codebase because it says *why* a
partition is dead, one named reason at a time. It is not there to save time,
because it doesn't.

## The strongest rule never appears in a difficulty rating

Rule-set reach, measured on boards carrying the same number of givens as the
shipped banks but **never filtered for solvability**, so the last column is not
circular. Each cell reads *share of surplus candidates eliminated* / *share of
boards finished outright*:

| board | region | ripple | hidden | lines | probe |
|---|---|---|---|---|---|
| 6×6 (N=40) | 15% / 0% | 52% / 0% | 63% / 5% | 63% / 5% | 82% / 13% |
| 8×8 (N=25) | 18% / 0% | 56% / 0% | 64% / 0% | 64% / 0% | 81% / 0% |

`lines` adds nothing at all to `hidden`. The ablation agrees — drop one
propagator from the strongest fixpoint, on 30 solvable 6×6 boards:

| dropped | candidates eliminated | boards finished |
|---|---|---|
| nothing | 100% | 30/30 |
| region | 97% | 27/30 |
| ripple | 16% | 0/30 |
| hidden | 67% | 10/30 |
| lines | 99% | 29/30 |

So the rule with the sharpest argument behind it is worth one percentage point
and one board, and **not one board in the shipped bank is labelled `lines`**.
Its entire contribution is upstream, on the skeleton, deciding which boards get
to exist at all. A rule can be load-bearing for the generator and dead weight for
the solver, and the difficulty column will never tell you.

The eponymous rule, meanwhile, is the workhorse: without `ripple` the solver
eliminates 16% of the candidates and finishes nothing.

## Generating a board

Two knobs, and they behave completely differently.

The **partition** is drawn first and is monotone in nothing. Draw it, ask the
solver whether it has any solution at all, and throw the whole thing away when it
does not — which, per the table above, is most of the time.

The **givens** are monotone and pleasant. A given is written on a cell whose
value the intended solution already fixes, so **adding one cannot change the
solution** — it can only remove rivals. Termination is free: in the worst case
every cell becomes a given and the board is pinned by construction. Size-1
regions are excluded from the pool, since a given there would repeat what the
partition already says.

Then the walk runs backwards and drops every given that is not pulling its
weight. The test is "can the rule set still finish the board", which is strictly
stronger than uniqueness — every propagator here is sound, so a rule set that
decides every cell has also *proved* the board unique. The sweep removes 43–48%
of the givens.

## The shipped banks

| board | regions | givens | difficulty |
|---|---|---|---|
| 6×6 (16) | 11.5 (2.4 of size 1, largest 5) | 1–7, mean 4.3 (8.2 before the sweep) | 10 hidden, 6 ripple |
| 8×8 (16) | 19.1 (4.8 of size 1, largest 6) | 4–12, mean 8.6 (15.1 before the sweep) | 15 hidden, 1 ripple |
| 10×10 (16) | 27.1 (6.4 of size 1, largest 7) | 13–21, mean 16.1 (28.4 before the sweep) | 16 hidden |

The capacity table of one shipped 6×6 board, which is what "the partition is
already the puzzle" looks like in practice:

```
v=1: 13 regions need one, board holds 18
v=2:  9 regions need one, board holds 12
v=3:  8 regions need one, board holds 12
v=4:  5 regions need one, board holds 12
v=5:  1 region  needs one, board holds  6
```

## Cross-checking

Every board is counted three ways:

- **by cells** — walk the grid in row-major order, trying every value a cell
  could hold
- **by regions** — hand each region a permutation of 1..*s* at a time
- **with propagation** — the rule sets plus search

The first two enumerate opposite halves of the problem and share nothing but the
geometry helpers. An independent `validate` re-reads the distance rule from
scratch, by brute force over every ordered pair in every line, and shares no code
with the propagators. Any unsound propagator shows up as a disagreement.

## Rule sets

| name | what it adds |
|---|---|
| `region` | a region of size *s* holds 1..*s*, once each |
| `ripple` | a placed *v* erases *v* within *v* steps along the row and column |
| `hidden` | a value with only one seat left in its region takes it |
| `lines` | demand from trapped regions against the line's capacity |
| `probe` | singleton consistency: assume a value, propagate, watch it die |

There is no line-scoped version of `hidden`, and the reason is worth stating: a
region **must** contain every value in 1..*s*, while a row promises nothing —
a row need not contain a 3 at all. Every counting argument is region-scoped and
every long-range argument is line-scoped. `lines` is the one place they meet,
and they meet only because the partition sometimes traps a region inside a line.

## Setup

```sh
npm install
npm run dev        # demo at http://localhost:5173
npm test           # 34 tests
npm run generate   # rebuild src/puzzles.json
npm run stats      # every number quoted above
npm run build
```

No runtime dependencies. TypeScript, Vite for the demo, Vitest for the tests.

## License

MIT

<!-- sen-publish:links -->
## Links

- 🌐 Demo: https://sen.ltd/portfolio/ripple-effect/
- 📝 記事: https://qiita.com/sen-ltd/items/ce26df45a2a6c7ed2436
- 📝 dev.to: https://dev.to/sendotltd/ripple-effect-the-rule-that-matters-most-never-shows-up-in-the-difficulty-rating-4n4g
<!-- /sen-publish:links -->
