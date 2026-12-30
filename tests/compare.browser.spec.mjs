import {test, expect} from '@playwright/test';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {createServer} from 'node:http';
import {bundle, embedFiles} from '../skills/qior/scripts/render.mjs';
import {openPool} from '../skills/qior/scripts/pool-store.mjs';
import {startServer} from '../skills/qior/scripts/pool-server.mjs';

const examples = resolve('skills/qior/examples');
const pages = JSON.parse(await readFile(`${examples}/pages.json`, 'utf8'));
const shot = (page, name) => process.env.QIOR_SHOTS ? page.screenshot({path:`output/shots/${name}.png`}) : null;
const names = ['design-a','design-b','compare-a-desktop','compare-b-desktop','compare-c-desktop','design-a','design-b','compare-a-desktop','compare-b-desktop','compare-c-desktop'];
const ten = {id:'2', key:'photo', question:'Which photo should lead the page?', implications:'It is the first thing visitors see.', options:names.map((n, i) => ({text:`Photo ${i + 1}`, file:`${n}.png`}))};
async function openSheet(page, packet, name) {
  await mkdir('output', {recursive:true});
  await writeFile(`output/${name}.html`, await bundle(packet, examples));
  await page.goto(pathToFileURL(resolve(`output/${name}.html`)).href);
}
const pane = (page, letter) => page.locator(`#viewer-stage [data-letter="${letter}"]`);
const inside = (page, letter) => pane(page, letter).frameLocator('iframe');

test('live pages compare in a sheet, scroll together, and can be chosen full screen', async ({page}) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await openSheet(page, pages, 'pages');
  await expect(page.locator('.pictures iframe').first().contentFrame().getByText('Good morning')).toBeVisible();
  await shot(page, 'c1-pages');
  await page.getByRole('button', {name:'Open A, Desktop 1280, full screen'}).click();
  // Chromium can drop a click that lands in the first moments of a new frame.
  await expect(async () => {
    await inside(page, 'a').getByRole('button').click();
    await expect(inside(page, 'a').getByText('Done for today')).toBeVisible({timeout:500});
  }).toPass({timeout:8000});
  await inside(page, 'a').locator('html').evaluate(() => scrollTo(0, 150));
  await expect.poll(() => page.evaluate('view.pageTop')).toBe(150);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#viewer-label')).toHaveText('B · Desktop 1280');
  await expect(inside(page, 'b').getByText('Good morning')).toBeVisible();
  await expect.poll(() => pane(page, 'b').locator('iframe').contentFrame().locator('html').evaluate(() => scrollY)).toBe(150);
  await page.locator('#viewer-options [data-go="a"]').click();
  await expect(inside(page, 'a').getByText('Done for today')).toBeVisible();
  await page.locator('#viewer-side').click();
  await shot(page, 'c2-pages-side');
  await page.locator('#viewer-next-view').click();
  await expect(inside(page, 'a').getByText('Good morning')).toBeVisible();
  await expect.poll(() => pane(page, 'a').locator('iframe').contentFrame().locator('html').evaluate(() => innerWidth)).toBe(390);
  await page.locator('#viewer-options [data-go="b"]').click();
  await page.getByRole('button', {name:'Choose B'}).click();
  await expect(page.locator('#output')).toHaveValue('1: b');
  expect(errors).toEqual([]);
});

test('a compared page can’t reach the sheet or the network', async ({page}) => {
  // Count what arrives, because the browser also lists requests its policy refused.
  const hits = [];
  const site = createServer((request, response) => { hits.push(request.url); response.end(); });
  await new Promise(done => site.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${site.address().port}`;
  const html = `<p id=r>start</p><script>let r='';try{parent.document.title='owned';r+='parent '}catch{r+='blocked '}fetch('${url}/fetch').then(()=>r+='net',()=>r+='offline').then(()=>document.getElementById('r').textContent=r)</script><img src="${url}/x.png">`;
  await openSheet(page, {...pages, questions:[{id:'1', kind:'comparison', question:'Safe?', implications:'x', options:['A','B'], images:[{html, alt:'A'}, {html, alt:'B'}]}]}, 'hostile');
  await expect(page.locator('.pictures iframe').first().contentFrame().locator('#r')).toHaveText('blocked offline');
  expect(await page.title()).toBe('QIOR · Pick a home page');
  expect(hits).toEqual([]);
  const open = await page.context().newPage();
  await open.setContent(html);
  await expect.poll(() => hits.toSorted()).toEqual(['/fetch', '/x.png']);
  site.close();
  site.closeAllConnections();
});

test('ten photos fit a sheet on a phone and page through full screen', async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  await openSheet(page, {...pages, questions:[ten]}, 'ten');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, 'c3-ten-phone');
  await page.getByRole('button', {name:'Open I full screen'}).click();
  await page.getByRole('button', {name:'Next option'}).click();
  await expect(page.locator('#viewer-label')).toHaveText('J');
  await shot(page, 'c4-ten-viewer');
  const box = await page.locator('#viewer-stage').boundingBox();
  await page.mouse.move(100, box.y + 100); await page.mouse.down(); await page.mouse.move(300, box.y + 105); await page.mouse.up();
  await expect(page.locator('#viewer-label')).toHaveText('I');
  await page.getByRole('button', {name:'Choose I'}).click();
  await expect(page.locator('#output')).toHaveValue('2: i');
});

test('the pool compares photos and live pages, and answering keeps pages in place', async ({page}) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const pool = await openPool(':memory:');
  const questions = structuredClone([ten, {...pages.questions[0], key:'home'}]);
  await embedFiles(questions, examples);
  pool.update({project:'Demo', questions});
  const site = await startServer({pool, home:'missing-home', port:0});
  try {
    await page.setViewportSize({width:1280, height:900});
    await page.goto(site.url);
    await expect(page.locator('.pictures img')).toHaveCount(10);
    await shot(page, 'c5-pool-ten');
    const home = page.locator('.question', {hasText:'Which home page'});
    await home.scrollIntoViewIfNeeded();
    const frame = home.locator('iframe').first();
    await expect(frame.contentFrame().getByText('Good morning')).toBeVisible();
    await frame.contentFrame().getByRole('button').evaluate(button => button.click());
    await home.getByRole('button', {name:'Ask first'}).click();
    await expect(home.getByRole('button', {name:'Save question'})).toBeVisible();
    await expect(frame.contentFrame().getByText('Done for today')).toBeVisible();
    await shot(page, 'c6-pool-pages');
    await home.getByRole('button', {name:'Cancel'}).click();
    await home.getByRole('button', {name:/^a Calm/}).click();
    await expect(home).toHaveCount(0);
    await page.getByRole('button', {name:'Open C full screen'}).click();
    await page.locator('#viewer-side').click();
    await shot(page, 'c7-pool-side');
    await page.locator('#viewer-options [data-go="c"]').click();
    await page.getByRole('button', {name:'Choose C', exact:true}).click();
    await expect.poll(() => pool.view().items.map(i => i.answer?.decision)).toEqual(['Photo 3','Calm, light background']);
    const direct = await fetch(site.url + pool.view().items[1].images[0].src);
    expect(direct.headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    expect(errors).toEqual([]);
  } finally { await new Promise(done => { site.server.close(done); site.server.closeAllConnections(); }); pool.close(); }
});
