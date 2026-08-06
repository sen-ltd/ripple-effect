// Headless check + screenshot. Drives the cached Chrome-for-Testing through
// playwright-core (there is no global playwright CLI on this machine).
//
//   node tools/shoot.mjs <url> <out.png>

import { chromium } from '/Users/me-mbp/Code/sen/portfolio/repos/slitherlink/node_modules/playwright-core/index.mjs';

const url = process.argv[2];
const out = process.argv[3];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(url, { waitUntil: 'networkidle' });

const cells = await page.locator('.cell').count();
const givens = await page.locator('.cell.given').count();
console.log(`cells=${cells} givens=${givens}`);

// A hint must actually deduce something.
await page.selectOption('#rules', 'ripple');
await page.click('#hint');
console.log(`hint: ${await page.locator('#status').textContent()}`);

// Solving must reach the win state and fill every cell.
await page.click('#solve');
await page.waitForTimeout(300);
const status = await page.locator('#status').textContent();
const filled = await page
  .locator('.cell')
  .evaluateAll((els) => els.filter((e) => e.textContent.trim().length > 0).length);
console.log(`after solve: status="${status}" filled=${filled}/${cells}`);

// Reload for a clean board, then shoot: the screenshot should show a puzzle,
// not the answer.
await page.reload({ waitUntil: 'networkidle' });
await page.click('#hint');
await page.waitForTimeout(200);

if (out) {
  await page.screenshot({ path: out });
  console.log(`wrote ${out}`);
}

console.log(errors.length === 0 ? 'JS errors: none' : `JS ERRORS:\n${errors.join('\n')}`);
await browser.close();
process.exit(errors.length === 0 && filled === cells ? 0 : 1);
