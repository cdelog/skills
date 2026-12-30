import {test, expect} from '@playwright/test';
import {readFile, writeFile, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPool} from '../skills/qior/scripts/pool-store.mjs';
import {embedFiles} from '../skills/qior/scripts/render.mjs';
import {startServer} from '../skills/qior/scripts/pool-server.mjs';

let pool, site;
const errors = [];
const habit = JSON.parse(await readFile(new URL('../skills/qior/examples/pool.json', import.meta.url), 'utf8'));
await embedFiles(habit.questions, 'skills/qior/examples');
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
  await streak.getByRole('button', {name:'Choose a and add a note'}).click();
  await page.keyboard.type('Only for daily habits.');
  await streak.getByRole('button', {name:'Answer (a)'}).click();
  await expect(streak).toHaveCount(0);
  await expect(page.getByText('Answered, not sent yet (1)')).toBeVisible();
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

test('a pencil holds the answer until its note is written', async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  await page.getByRole('button', {name:/Garden/}).click();
  const units = card(page, 'bed sizes'), answer = () => pool.view().items.find(i => i.key === 'units').answer;
  const pencil = await units.getByRole('button', {name:'Choose b and add a note'}).boundingBox();
  expect(Math.min(pencil.width, pencil.height)).toBeGreaterThanOrEqual(44);
  await expect(units.getByRole('textbox')).toHaveCount(0);
  await units.getByRole('button', {name:'Choose b and add a note'}).click();
  await expect(units.getByRole('textbox')).toBeFocused();
  await page.keyboard.type('Round to the nearest inch');
  await shot(page, '10-note');
  // Another option takes the note over, and nothing is answered yet.
  await units.getByRole('button', {name:/Feet/}).click();
  await expect(units.getByLabel('Your note with (a)')).toHaveValue('Round to the nearest inch');
  expect(answer()).toBeFalsy();
  // The options changing underneath asks for another look.
  pool.update({...garden, questions:[{...garden.questions[0], options:['Feet and inches','Meters']}]});
  await expect(units.getByText('Feet and inches')).toBeVisible();
  await units.getByRole('button', {name:'Answer (a)'}).click();
  await expect(page.locator('#status')).toHaveText(/reworded while you were writing/);
  await units.getByRole('button', {name:'Answer (a)'}).click();
  await expect(units).toHaveCount(0);
  expect(answer()).toMatchObject({option:'a', note:'Round to the nearest inch'});
  // Undo brings the note back with its option.
  await page.getByRole('button', {name:'Undo'}).click();
  await expect(units.getByLabel('Your note with (a)')).toHaveValue('Round to the nearest inch');
  await units.getByRole('button', {name:'Cancel'}).click();
  await expect(units.getByRole('textbox')).toHaveCount(0);
  // Past the double tap guard, which a person can't outrun here.
  await page.waitForTimeout(400);
  await units.getByRole('button', {name:/Meters/}).click();
  await expect(units).toHaveCount(0);
  expect(answer().option).toBe('b');
  expect(answer().note).toBeUndefined();
});

test('keyboard answers, and text from agents stays text', async ({page}) => {
  pool.update({project:'Garden planner', questions:[{...garden.questions[0], key:'html', question:'Is <img src=x onerror=alert(1)> text?'}]});
  await page.getByRole('button', {name:/Garden/}).click();
  await expect(page.getByText('Is <img src=x onerror=alert(1)> text?')).toBeVisible();
  await page.keyboard.press('j');
  await page.keyboard.press('b');
  await expect(card(page, 'bed sizes')).toHaveCount(0);
  expect(pool.view().items.find(i => i.key === 'units').answer.decision).toBe('Meters');
  await expect(card(page, 'alert(1)')).toBeFocused();
});

test('a list of text changes clears as it is approved, and any of them can be taken back', async ({page}) => {
  const lines = [['empty','No habits','No habits yet','Add your first habit'],['error','Load failed','Error: {code}','Could not load. / Retry'],['tip','Tip under the title','Tap a habit to mark it as done',''],['badge','Streak badge','','{count} days'],['save','Save button','Submit','Save']];
  pool.update({project:'Garden planner', edits:lines.map(([key, where, old, next]) => ({key, topic:'Words on the home page', where, old, new:next}))});
  await page.setViewportSize({width:390, height:844});
  await page.getByRole('button', {name:/Garden/}).click();
  await expect(page.locator('.edit')).toHaveCount(5);
  await shot(page, '7-edits');
  const line = where => page.locator('.edit', {has:page.getByRole('heading', {name:where, exact:true})});
  await line('No habits').getByRole('button', {name:'Approve'}).click();
  await expect(line('No habits')).toHaveCount(0);
  await line('Load failed').getByRole('button', {name:'Edit'}).click();
  await expect(line('Load failed').getByRole('textbox')).toHaveValue('Could not load. / Retry');
  await line('Load failed').getByRole('textbox').fill('Could not load. Try again.');
  await line('Load failed').getByRole('button', {name:'Use this'}).click();
  await expect(line('Load failed')).toHaveCount(0);
  await page.waitForTimeout(400);
  await line('Tip under the title').getByRole('button', {name:'Keep old'}).click();
  await expect(line('Tip under the title')).toHaveCount(0);
  await page.getByRole('button', {name:'Undo'}).click();
  await expect(line('Tip under the title')).toBeVisible();
  await page.getByRole('button', {name:'Approve all 3 texts'}).click();
  await expect(page.locator('.edit')).toHaveCount(0);
  await page.getByText('Answered, not sent yet (5)').click();
  await expect(page.getByText('Approved: remove it')).toBeVisible();
  await page.locator('.row', {hasText:'Could not load. Try again.'}).getByRole('button', {name:'Change'}).click();
  await expect(line('Load failed').getByRole('textbox')).toHaveValue('Could not load. Try again.');
  await line('Load failed').getByRole('button', {name:'Use this'}).click();
  await expect(line('Load failed')).toHaveCount(0);
  await shot(page, '8-edits-answered');
  await page.getByRole('button', {name:'Send to the agent'}).click();
  await expect(page.getByText('With the agent (5)')).toBeVisible();
  expect(pool.inbox({project:'Garden planner'}).map(i => [i.key, i.answer.option ?? i.answer.decision])).toEqual([['empty','a'],['error','Could not load. Try again.'],['tip','a'],['badge','a'],['save','a']]);
});

test('a double tap answers one question, not the one that slides into its place', async ({page}) => {
  pool.update({project:'Garden planner', complete:true, questions:[], edits:['One','Two','Three'].map(name => ({key:name, where:name, old:'x', new:name}))});
  await page.getByRole('button', {name:/Garden/}).click();
  await expect(page.locator('.edit')).toHaveCount(3);
  const box = await page.getByRole('button', {name:'Approve', exact:true}).first().boundingBox();
  await page.mouse.dblclick(box.x + 20, box.y + 20, {delay:20});
  await page.waitForTimeout(300);
  await expect(page.locator('.edit')).toHaveCount(2);
});

test('a to-do names its chat, and tells that agent to get ready', async ({page}) => {
  const dir = await mkdtemp(join(tmpdir(), 'qior-start-')), log = join(dir, 'log.txt');
  await writeFile(join(dir, 'wake.mjs'), "import {appendFileSync} from 'node:fs';let t='';for await(const c of process.stdin)t+=c;if(process.argv[3]==='broken')process.exit(1);appendFileSync(process.argv[2],process.argv[3]+'\\n'+t);");
  const waking = await startServer({pool, home:'missing-home', port:0, wake:[process.execPath, join(dir, 'wake.mjs'), log, '{address}']});
  try {
    pool.update({project:'Garden planner', source:'lead', address:'garden-chat', agent:'Garden helper', tasks:[{key:'soil', task:'Test the soil by the fence.', detail:'The kit is in the shed.'}]});
    pool.update({project:'Garage', source:'lead', address:'broken', tasks:[{key:'lamp', task:'Hang the lamp.'}]});
    await page.setViewportSize({width:390, height:844});
    await page.goto(waking.url);
    await page.getByRole('button', {name:/^To do/}).click();
    const soil = card(page, 'Test the soil');
    await expect(soil.getByText('Garden helper chat')).toBeVisible();
    await soil.getByRole('textbox').fill('I have ten minutes.');
    await soil.getByRole('button', {name:'Let’s do it'}).click();
    await expect(soil.getByText('Garden helper is getting ready.')).toBeVisible();
    await shot(page, '9-todo-started');
    const sent = await readFile(log, 'utf8');
    expect(sent).toMatch(/^garden-chat\n/);
    expect(sent).toContain('Test the soil by the fence.\nThe kit is in the shed.\n\nThe owner added: I have ten minutes.');
    await card(page, 'Hang the lamp').getByRole('button', {name:'Let’s do it'}).click();
    await expect(page.locator('#status')).toHaveText(/didn’t get through/);
    await expect(card(page, 'Hang the lamp').getByText('is getting ready')).toHaveCount(0);
    expect(pool.update({project:'Garage', source:'lead', close:[{key:'lamp', note:'Hung.'}]}).refused).toHaveLength(1);
    expect(pool.update({project:'Garden planner', source:'lead', close:[{key:'soil', note:'The soil is fine.'}]}).closed).toEqual(['soil']);
    await expect(soil).toHaveCount(0);
  } finally { await new Promise(done => { waking.server.close(done); waking.server.closeAllConnections(); }); }
});
