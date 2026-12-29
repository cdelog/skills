import {test, expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {embedFiles} from '../skills/qior/scripts/render.mjs';
import {openPool} from '../skills/qior/scripts/pool-store.mjs';
import {makeHandler} from '../skills/qior/scripts/pool-mcp.mjs';

const examples = resolve('skills/qior/examples');
const shot = (page, name) => process.env.QIOR_SHOTS ? page.screenshot({path:`output/shots/${name}.png`, fullPage:true}) : null;
// The policy T3 Code puts on an in-chat page.
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src blob:; object-src 'none'; base-uri 'none'; form-action 'none'";

// A small stand-in for a chat app: sandboxed frame, size reports, and one confirmation per change.
async function openChat(page, {asleep = false} = {}) {
  const pool = await openPool(':memory:');
  const {questions:[pages]} = JSON.parse(await readFile(`${examples}/pages.json`, 'utf8'));
  const questions = [
    {key:'photo', question:'Which photo should lead the page?', implications:'It is the first thing visitors see.', options:['design-a','design-b','compare-a-desktop','compare-b-desktop'].map((n, i) => ({text:`Photo ${i + 1}`, file:`${n}.png`}))},
    {...pages, key:'home'},
    {key:'name', question:'What should we call it?', implications:'It goes on the sign.', options:['Harbor','Field'], recommended:true}];
  await embedFiles(questions, examples);
  pool.update({project:'Demo', questions});
  const handle = makeHandler({pool, home:'missing-home'});
  const rpc = async (method, params) => { const r = await handle({jsonrpc:'2.0', id:1, method, params}); if (r.error) throw Error(r.error.message); return r.result; };
  const chat = {pool, prompts:[], messages:[], asleep, allow:true};
  const {tools} = await rpc('tools/list');
  await page.exposeFunction('hostCall', async (method, params) => {
    if (method === 'ui/message') { chat.messages.push(params.content[0].text); return {}; }
    if (chat.asleep) throw Error('The session has stopped.');
    if (!tools.find(t => t.name === params.name).annotations.readOnlyHint) { chat.prompts.push(params.arguments); if (!chat.allow) throw Error('Declined by the user.'); }
    return rpc(method, params);
  });
  const html = (await rpc('resources/read', {uri:'ui://qior/questions'})).contents[0].text.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${CSP}">`);
  const result = await rpc('tools/call', {name:'show_questions', arguments:{project:'Demo'}});
  await page.route('http://chat.test/', route => route.fulfill({contentType:'text/html', body:'<meta name="viewport" content="width=device-width"><body style="margin:0;background:#fff"><iframe id="app" sandbox="allow-scripts" style="width:100%;border:0;height:300px"></iframe>'}));
  await page.goto('http://chat.test/');
  await page.evaluate(([html, result]) => {
    const frame = document.getElementById('app'), send = m => frame.contentWindow.postMessage({jsonrpc:'2.0', ...m}, '*');
    addEventListener('message', async ({data:m}) => {
      if (m.method === 'ui/initialize') return send({id:m.id, result:{protocolVersion:'2026-01-26', hostContext:{theme:'light'}}});
      if (m.method === 'ui/notifications/initialized') { send({method:'ui/notifications/tool-input', params:{arguments:{project:'Demo'}}}); return send({method:'ui/notifications/tool-result', params:result}); }
      if (m.method === 'ui/notifications/size-changed') return void (frame.style.height = `${m.params.height}px`);
      if (m.id === undefined) return;
      try { send({id:m.id, result:await window.hostCall(m.method, m.params)}); } catch (error) { send({id:m.id, error:{code:-32000, message:error.message}}); }
    });
    frame.srcdoc = html;
  }, [html, result]);
  return {...chat, chat, app:page.locator('#app').contentFrame()};
}

test('questions, photos and live pages are answered inside a chat with one confirmation', async ({page}) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({width:390, height:844});
  const {pool, chat, app} = await openChat(page);
  await expect(app.locator('.pictures img')).toHaveCount(4);
  await expect(app.locator('.pictures iframe').first().contentFrame().getByText('Good morning')).toBeVisible();
  await expect(app.locator('.waiting')).toHaveCount(0);
  expect(await app.locator('html').evaluate(el => el.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, 'm1-chat');
  await app.getByRole('button', {name:'Open C full screen'}).click();
  await shot(page, 'm2-chat-viewer');
  // Chromium can drop a click just after the frame moves, as the screenshot makes it do.
  await expect(async () => {
    await app.getByRole('button', {name:'Choose C'}).click({timeout:500});
    await expect(app.locator('#viewer')).toBeHidden({timeout:500});
  }).toPass({timeout:8000});
  await app.getByRole('button', {name:/^b Night/}).click();
  await app.locator('.question', {hasText:'What should we call it'}).getByRole('button', {name:'Custom answer'}).click();
  await expect(app.locator('#send')).toHaveText('Send 2 answers');
  await app.locator('.question', {hasText:'What should we call it'}).getByRole('textbox').fill('Lantern');
  expect(chat.prompts).toHaveLength(0);
  chat.allow = false;
  await app.locator('#send').click();
  await expect(app.getByText('Not sent. Your answers are still here.')).toBeVisible();
  chat.allow = true;
  await app.locator('#send').click();
  await expect(app.getByText('Sent 3.')).toBeVisible();
  await shot(page, 'm3-chat-sent');
  expect(chat.prompts).toHaveLength(2);
  expect(chat.prompts[1].answers.map(a => a.answer)).toEqual(['c) Photo 3','b) Night, dark background','Lantern']);
  expect(pool.inbox({project:'Demo'}).map(i => i.answer.decision)).toEqual(['Photo 3','Night, dark background','Lantern']);
  expect(errors).toEqual([]);
  pool.close();
});

test('answers still get through as a message when the chat session is asleep', async ({page}) => {
  const {pool, chat, app} = await openChat(page, {asleep:true});
  await expect(async () => {
    const harbor = app.getByRole('button', {name:/^a Harbor/});
    if (await harbor.getAttribute('aria-pressed') === 'false') await harbor.click();
    await expect(app.locator('#send')).toHaveText('Send 1 answer', {timeout:500});
  }).toPass({timeout:8000});
  await app.locator('#send').click();
  await expect(app.getByText('Sent as a message in this chat.')).toBeVisible();
  expect(chat.messages[0]).toContain('name: What should we call it?\na) Harbor');
  expect(pool.inbox({project:'Demo'})).toEqual([]);
  pool.close();
});
