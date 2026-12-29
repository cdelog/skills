import {test, expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {openPool} from '../skills/qior/scripts/pool-store.mjs';
import {embedImages} from '../skills/qior/scripts/render.mjs';
import {startServer} from '../skills/qior/scripts/pool-server.mjs';

let pool, site;
const errors = [];
const habit = JSON.parse(await readFile(new URL('../skills/qior/examples/pool.json', import.meta.url), 'utf8'));
await embedImages(habit.questions, 'skills/qior/examples');
const garden = {project:'Garden planner', questions:[{key:'units', question:'Which units should bed sizes use?', implications:'It sets every size field.', options:['Feet','Meters'], recommended:true}], complete:true};
const shot = (page, name) => process.env.QIOR_SHOTS ? page.screenshot({path:`output/shots/${name}.png`, fullPage:true}) : null;
const card = (page, text) => page.locator('.question', {hasText:text});

test.beforeEach(async ({page}) => {
  pool = await openPool(':memory:');
  pool.update(structuredClone(habit)); pool.update(garden);
  site = await startServer({pool, home:'missing-home', port:0});
  errors.length = 0;
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(site.url);
});
test.afterEach(async () => { await new Promise(done => { site.server.close(done); site.server.closeAllConnections(); }); pool.close(); expect(errors).toEqual([]); });

test('answer one project, follow up, send, and move to the next', async ({page}) => {
  await page.getByRole('button', {name:/Habit tracker/}).click();
  await expect(card(page, 'easier for you to scan').locator('img').first()).toHaveJSProperty('naturalWidth', 560);
  await shot(page, '1-open');
  const streak = card(page, 'missed day reset');
  await streak.getByRole('button', {name:/Allow one/}).click();
  await streak.getByLabel('Optional note').fill('Only for daily habits.');
  await expect(streak.getByText('Saved', {exact:true})).toBeVisible();
  expect(pool.view().items[0].answer).toMatchObject({option:'a', note:'Only for daily habits.'});
  await card(page, 'run of days').getByRole('button', {name:'Ask first'}).click();
  await page.keyboard.type('What do other apps say?');
  await page.getByRole('button', {name:'Save question'}).click();
  await card(page, 'easier for you').getByRole('button', {name:'Make it a to-do'}).click();
  await page.getByRole('button', {name:'Move to my to-do list'}).click();
  await expect(card(page, 'easier for you')).toHaveCount(0);
  await expect(page.getByRole('heading', {name:'That’s all of them'})).toBeVisible();
  await shot(page, '2-answered');
  await page.getByRole('button', {name:'Send to the agent'}).click();
  await expect(page.getByText('With the agent (2)')).toBeVisible();
  expect(pool.inbox({project:'Habit tracker'}).map(i => i.answer.type)).toEqual(['option','clarify']);
  pool.update({project:'Habit tracker', source:'lead', replies:[{key:'streak-name', text:'Most say streak. One says chain.'}]});
  await expect(card(page, 'run of days').getByText('Most say streak.')).toBeVisible();
  await expect(card(page, 'run of days').getByText('What do other apps say?')).toBeVisible();
  await shot(page, '3-followup');
  await page.emulateMedia({colorScheme:'dark'});
  await shot(page, '3-dark');
  await page.setViewportSize({width:390, height:800});
  await shot(page, '4-phone');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', {name:/^To do/}).click();
  await expect(page.getByText('Create the app store developer account.')).toBeVisible();
  await shot(page, '5-todo');
});

test('a rewording mid-answer keeps the typing and refuses the stale choice', async ({page}) => {
  await page.getByRole('button', {name:/Garden/}).click();
  const units = card(page, 'bed sizes');
  await units.getByRole('button', {name:'Custom answer'}).click();
  await page.keyboard.type('Ask on first run');
  pool.update({...garden, questions:[{...garden.questions[0], options:['Feet and inches','Meters']}]});
  await expect(units.getByText('Feet and inches')).toBeVisible();
  await expect(units.locator('textarea')).toHaveValue('Ask on first run');
  await expect(units.locator('textarea')).toBeFocused();
  await page.keyboard.type(', then remember it');
  await page.route('**/api/state', route => route.abort());
  pool.update({...garden, questions:[]});
  await page.getByRole('button', {name:'Save answer'}).click();
  await expect(page.locator('#status')).toHaveText(/closed while you were reading/);
  await page.unroute('**/api/state');
  await expect(page.getByText('Nothing needs you here')).toBeVisible();
  await page.getByRole('button', {name:'History'}).click();
  await page.getByText('Which units should bed sizes use?', {exact:true}).click();
  await shot(page, '6-history');
  await page.getByRole('button', {name:'Reopen'}).click();
  await page.getByRole('button', {name:/^Questions/}).click();
  await expect(units).toBeVisible();
});

test('keyboard answers, and text from agents stays text', async ({page}) => {
  pool.update({project:'Garden planner', questions:[{...garden.questions[0], key:'html', question:'Is <img src=x onerror=alert(1)> text?'}]});
  await page.getByRole('button', {name:/Garden/}).click();
  await expect(page.getByText('Is <img src=x onerror=alert(1)> text?')).toBeVisible();
  await page.keyboard.press('j');
  await page.keyboard.press('b');
  await expect(card(page, 'bed sizes').getByRole('button', {name:'Meters'})).toHaveAttribute('aria-pressed', 'true');
});
