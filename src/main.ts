// The demo. Boards come from the pregenerated bank; the solver in the page is
// the same one the tests and the stats tool use.

import bank from './puzzles.json';
import {
  RuleSet,
  bit,
  colOf,
  isComplete,
  makeBoard,
  only,
  popcount,
  propagatorFor,
  rowOf,
  toGrid,
  validate,
} from './ripple';
import { PuzzleJSON, puzzleFromJSON } from './generate';

interface BankEntry extends PuzzleJSON {
  solution: number[];
  difficulty: string;
  givensBeforePrune: number;
}

const BANK = bank as unknown as Record<string, BankEntry[]>;

const $ = <T extends Element>(id: string): T => document.getElementById(id) as unknown as T;
const boardEl = $<HTMLDivElement>('board');
const statusEl = $<HTMLSpanElement>('status');
const sizeEl = $<HTMLSelectElement>('size');
const rulesEl = $<HTMLSelectElement>('rules');

let entry: BankEntry;
let puzzle = puzzleFromJSON(BANK['8'][0]);
let grid = new Int32Array(0);
let cellEls: HTMLDivElement[] = [];
let selected = -1;
let solved = false;

function loadBoard(n: number, index?: number): void {
  const list = BANK[String(n)];
  const i = index ?? Math.floor(Math.random() * list.length);
  entry = list[i];
  puzzle = puzzleFromJSON(entry);
  grid = Int32Array.from(puzzle.givens);
  selected = -1;
  solved = false;
  render();
  const sizes = puzzle.regions.map((r) => r.length);
  setStatus(
    `${n}×${n} · ${puzzle.regions.length} regions of 1–${Math.max(...sizes)} cells · ` +
      `${entry.givens.length} givens (${entry.givensBeforePrune} before the redundancy sweep) · ` +
      `needs ${entry.difficulty}`,
  );
}

function render(): void {
  const n = puzzle.n;
  boardEl.style.gridTemplateColumns = `repeat(${n}, var(--cell))`;
  boardEl.replaceChildren();
  cellEls = [];
  for (let k = 0; k < n * n; k++) {
    const el = document.createElement('div');
    el.className = 'cell';
    el.dataset.k = String(k);
    // A thick edge wherever the region changes, which is the only thing that
    // tells the player what "1..s" means for this cell.
    const r = rowOf(k, n);
    const c = colOf(k, n);
    const id = puzzle.regionOf[k];
    if (r === 0 || puzzle.regionOf[k - n] !== id) el.classList.add('bt');
    if (r === n - 1 || puzzle.regionOf[k + n] !== id) el.classList.add('bb');
    if (c === 0 || puzzle.regionOf[k - 1] !== id) el.classList.add('bl');
    if (c === n - 1 || puzzle.regionOf[k + 1] !== id) el.classList.add('br');
    if (puzzle.givens[k]) el.classList.add('given');
    boardEl.append(el);
    cellEls.push(el);
  }
  paint();
}

function paint(): void {
  for (let k = 0; k < grid.length; k++) {
    cellEls[k].textContent = grid[k] ? String(grid[k]) : '';
    cellEls[k].classList.toggle('filled', !puzzle.givens[k] && grid[k] > 0);
    cellEls[k].classList.toggle('sel', k === selected);
  }
}

function setStatus(text: string, cls = ''): void {
  statusEl.textContent = text;
  statusEl.className = cls;
}

function checkWin(): void {
  if (solved) return;
  if (validate(grid, puzzle)) {
    solved = true;
    setStatus('Solved — every region complete and every ripple respected.', 'win');
  }
}

function setCell(k: number, v: number): void {
  if (puzzle.givens[k]) return;
  grid[k] = v;
  paint();
  checkWin();
}

boardEl.addEventListener('click', (ev) => {
  const el = (ev.target as HTMLElement | null)?.closest('.cell') as HTMLElement | null;
  if (!el || el.dataset.k === undefined) return;
  const k = Number(el.dataset.k);
  selected = k;
  if (puzzle.givens[k]) {
    paint();
    return;
  }
  const size = puzzle.regions[puzzle.regionOf[k]].length;
  setCell(k, grid[k] >= size ? 0 : grid[k] + 1);
});

window.addEventListener('keydown', (ev) => {
  if (selected < 0) return;
  if (ev.key >= '1' && ev.key <= '9') {
    const size = puzzle.regions[puzzle.regionOf[selected]].length;
    const v = Number(ev.key);
    if (v <= size) setCell(selected, v);
  } else if (ev.key === '0' || ev.key === 'Backspace' || ev.key === 'Delete') {
    setCell(selected, 0);
  }
});

$('new').addEventListener('click', () => loadBoard(Number(sizeEl.value)));
sizeEl.addEventListener('change', () => loadBoard(Number(sizeEl.value)));

$('clear').addEventListener('click', () => {
  grid = Int32Array.from(puzzle.givens);
  solved = false;
  paint();
  setStatus('Cleared.');
});

$('hint').addEventListener('click', () => {
  const rules = rulesEl.value as RuleSet;
  // Feed the solver what the player has written so far, then look for the first
  // cell it can settle that the player has not.
  const b = makeBoard(puzzle);
  for (let k = 0; k < grid.length; k++) if (grid[k]) b[k] &= bit(grid[k]);
  for (let k = 0; k < b.length; k++) {
    if (b[k] === 0) {
      setStatus('That grid already breaks a rule — clear a cell and try again.', 'err');
      return;
    }
  }
  if (!propagatorFor(rules)(b, puzzle)) {
    setStatus(`The ${rules} rules say this grid is already contradictory.`, 'err');
    return;
  }
  for (let k = 0; k < b.length; k++) {
    const v = only(b[k]);
    if (!v || grid[k]) continue;
    setCell(k, v);
    cellEls[k].classList.remove('flash');
    void cellEls[k].offsetWidth;
    cellEls[k].classList.add('flash');
    setStatus(`${rules}: r${rowOf(k, puzzle.n) + 1}c${colOf(k, puzzle.n) + 1} must be ${v}.`);
    return;
  }
  // Nothing pinned down, but the rules may still have narrowed something.
  let tightest = -1;
  for (let k = 0; k < b.length; k++) {
    if (grid[k]) continue;
    if (tightest < 0 || popcount(b[k]) < popcount(b[tightest])) tightest = k;
  }
  if (tightest >= 0 && popcount(b[tightest]) > 1) {
    setStatus(
      `The ${rules} rules cannot pin a cell here — the closest is ` +
        `r${rowOf(tightest, puzzle.n) + 1}c${colOf(tightest, puzzle.n) + 1}, down to ` +
        `${popcount(b[tightest])} candidates.`,
    );
  } else {
    setStatus(`The ${rules} rules cannot deduce anything more here.`);
  }
});

$('solve').addEventListener('click', () => {
  const b = makeBoard(puzzle);
  if (propagatorFor('probe')(b, puzzle) && isComplete(b) && validate(toGrid(b), puzzle)) {
    grid = Int32Array.from(toGrid(b));
  } else {
    // Fall back to the stored solution — every bank board has one.
    grid = Int32Array.from(entry.solution);
  }
  solved = false;
  selected = -1;
  paint();
  checkWin();
  if (!solved) setStatus('Solved.', 'win');
});

sizeEl.value = '8';
loadBoard(8, 0);
