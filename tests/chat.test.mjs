import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {openPool} from '../skills/qior/scripts/pool-store.mjs';
import {makeHandler} from '../skills/qior/scripts/pool-mcp.mjs';

const ask = (key, extra = {}) => ({key, question:`Pick ${key}?`, implications:'It matters.', options:['One','Two'], ...extra});
async function setup() {
  const pool = await openPool(':memory:');
  pool.update({project:'Demo', questions:[ask('first'), ask('second')], tasks:[{key:'t', task:'Sign in.'}]});
  const handle = makeHandler({pool, home:'missing-home'});
  const call = async (name, args) => (await handle({jsonrpc:'2.0', id:1, method:'tools/call', params:{name, arguments:args}})).result;
  return {pool, handle, call};
}

test('the agent sees one tool, and only the page can answer', async () => {
  const {handle, pool} = await setup();
  const {tools} = (await handle({jsonrpc:'2.0', id:1, method:'tools/list'})).result;
  assert.deepEqual(tools.filter(t => !t._meta.ui.visibility).map(t => t.name), ['show_questions']);
  assert.deepEqual(tools.filter(t => !t.annotations.readOnlyHint).map(t => t.name), ['send_answers']);
  assert.equal(await handle({jsonrpc:'2.0', method:'notifications/initialized'}), undefined);
  assert.equal((await handle({jsonrpc:'2.0', id:2, method:'nope'})).error.code, -32601);
  pool.close();
});

test('answers are saved and sent together, and a reworded question refuses only its own', async () => {
  const {pool, call} = await setup();
  const {questions} = (await call('show_questions', {project:'demo'})).structuredContent;
  assert.deepEqual(questions.map(q => q.key), ['first','second']);
  pool.update({project:'Demo', questions:[ask('second', {question:'Pick another?'})]});
  const {saved, refused} = (await call('send_answers', {project:'Demo', answers:questions.map(q => ({id:q.id, revision:q.revision, type:'option', option:'b', note:'n'}))})).structuredContent;
  assert.deepEqual(saved, [questions[0].id]);
  assert.match(refused[0].why, /changed while you were reading/);
  assert.deepEqual(pool.inbox({project:'Demo'}).map(i => [i.key, i.answer.decision, i.answer.note]), [['first','Two','n']]);
  pool.close();
});

test('text changes reach the page with their old and new words', async () => {
  const {pool, call} = await setup();
  pool.update({project:'Demo', edits:[{key:'line', where:'Title', old:'Hi', new:'Hello'}]});
  assert.deepEqual((await call('show_questions', {project:'Demo', keys:['line']})).structuredContent.questions[0].edit, {old:'Hi', new:'Hello'});
  pool.close();
});

test('an unknown project is an error the agent can act on, and keys narrow the list', async () => {
  const {pool, call} = await setup();
  const wrong = await call('show_questions', {project:'Dmeo'});
  assert.equal(wrong.isError, true);
  assert.match(wrong.content[0].text, /The pool has: Demo/);
  assert.deepEqual((await call('show_questions', {project:'Demo', keys:['second']})).structuredContent.questions.map(q => q.key), ['second']);
  pool.close();
});

test('a copied skill answers over stdio', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qior-chat-'));
  await cp(resolve('skills/qior'), join(dir, 'qior'), {recursive:true});
  const child = spawn(process.execPath, [join(dir, 'qior/scripts/pool-mcp.mjs')], {cwd:dir, env:{...process.env, QIOR_HOME:join(dir, 'home')}});
  const lines = [];
  let out = '', err = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { err += d; });
  child.stdin.end([{id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}}, {id:2, method:'resources/read', params:{uri:'ui://qior/questions'}}].map(m => JSON.stringify({jsonrpc:'2.0', ...m})).join('\n') + '\n');
  await new Promise(done => child.on('close', done));
  for (const line of out.trim().split('\n')) lines.push(JSON.parse(line));
  const by = id => lines.find(l => l.id === id).result;
  assert.equal(err, '');
  assert.equal(by(1).protocolVersion, '2025-06-18');
  assert.equal(by(2).contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.doesNotMatch(by(2).contents[0].text, /%%[A-Z]+%%/);
});
