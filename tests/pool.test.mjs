import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {cp, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {openPool} from '../skills/qior/scripts/pool-store.mjs';
import {startServer} from '../skills/qior/scripts/pool-server.mjs';

const exec = promisify(execFile);
const q = (key, extra = {}) => ({key, topic:'Login', question:`Which ${key}?`, implications:'It sets the login page.', options:['One','Two'], recommended:true, ...extra});
const packet = (extra = {}) => ({project:'Demo', source:'lead', address:'chat-1', ...extra});
const only = pool => pool.view().items[0];
const answer = (pool, value = 'a', now) => { const i = only(pool); pool.respond({id:i.id, revision:i.revision, type:'option', value}, now); };

test('a question keeps its history through follow-ups, rewording and the final answer', async () => {
  const pool = await openPool(':memory:');
  assert.deepEqual(pool.update(packet({questions:[q('provider')]})).added, ['provider']);
  let item = only(pool);
  pool.respond({id:item.id, revision:1, type:'clarify', note:'Which one is cheaper?'});
  assert.equal(pool.inbox({project:'demo'}).length, 0, 'unsent answers stay with the owner');
  assert.deepEqual(pool.send({project:'Demo'}), [{project:'Demo', source:'lead', count:1, address:'chat-1'}]);
  assert.equal(pool.inbox({project:'demo'})[0].answer.questionForAgent, 'Which one is cheaper?');
  assert.deepEqual(pool.update(packet({questions:[q('provider', {options:['One, $5','Two, $9'], reply:'One is cheaper.'})]})).changed, ['provider']);
  item = only(pool);
  assert.equal(item.state, 'open');
  assert.equal(item.revision, 2);
  assert.deepEqual(item.thread.map(e => e.type), ['asked','answered','changed','reply']);
  assert.deepEqual(item.thread[2].before.options, ['One','Two']);
  answer(pool);
  pool.send();
  const [received] = pool.inbox({project:'Demo', source:'lead'});
  assert.equal(received.answer.decision, 'One, $5');
  assert.equal(received.thread.length, 3);
  assert.deepEqual(pool.update(packet({close:[{key:'provider', note:'Using One.'}]})).closed, ['provider']);
  assert.equal(pool.inbox({project:'Demo'}).length, 0);
  assert.equal(pool.history()[0].outcome, 'Using One.');
  pool.close();
});

test('an answer to an outdated question is refused, and an unread answer is never overwritten', async () => {
  const pool = await openPool(':memory:');
  pool.update(packet({questions:[q('a')]}));
  const stale = only(pool);
  pool.update(packet({questions:[q('a', {options:['Three','Four']})]}));
  assert.throws(() => pool.respond({id:stale.id, revision:stale.revision, type:'option', value:'a'}), e => e.conflict && /changed while/.test(e.message));
  answer(pool, 'b');
  const attempts = [
    {questions:[q('a', {options:['Five','Six']})]}, {replies:[{key:'a', text:'Hello'}]}, {close:[{key:'a', note:'Moot', withdrawn:true}]}
  ];
  for (const attempt of attempts) assert.match(pool.update(packet(attempt)).refused[0].why, /not read it/);
  assert.deepEqual(pool.update(packet({questions:[], complete:true})).withdrawn, [], 'confirming a list never drops an answer');
  assert.equal(only(pool).answer.decision, 'Four');
  pool.send();
  pool.inbox({project:'Demo'});
  pool.respond({id:stale.id, type:'reopen'});
  assert.match(pool.update(packet({close:[{key:'a', note:'Applied'}]})).refused[0].why, /no answer/, 'the owner took it back first');
  pool.update(packet({close:[{key:'a', note:'We already picked Four.', withdrawn:true}]}));
  assert.throws(() => pool.respond({id:stale.id, revision:2, type:'option', value:'a'}), /already picked Four/);
  assert.match(pool.update(packet({questions:[q('a')]})).refused[0].why, /Already closed/);
  pool.respond({id:stale.id, type:'reopen'});
  assert.match(pool.update(packet({questions:[], complete:true})).refused[0].why, /owner reopened/);
  assert.equal(only(pool).state, 'open');
  pool.close();
});

test('a complete list withdraws only this agent’s leftover questions', async () => {
  const pool = await openPool(':memory:');
  pool.update(packet({questions:[q('keep'), q('drop')], tasks:[{key:'buy', task:'Buy the domain.'}]}));
  pool.update(packet({source:'other', questions:[q('theirs')]}));
  const result = pool.update(packet({questions:[q('keep')], complete:true}), 5000);
  assert.deepEqual([result.unchanged, result.withdrawn], [['keep'], ['drop']]);
  assert.deepEqual(pool.view().items.map(i => i.key), ['keep','buy','theirs']);
  assert.equal(pool.view().sources.find(s => s.source === 'lead').confirmedAt, 5000);
  pool.close();
});

test('questions can become to-dos and come back to the agent when done', async () => {
  const pool = await openPool(':memory:');
  pool.update(packet({questions:[q('lease')], tasks:[{key:'buy', task:'Buy the domain.', detail:'It costs $12.'}]}));
  const [lease, buy] = pool.view().items;
  pool.respond({id:lease.id, revision:1, type:'todo', note:'Ask the landlord.'});
  assert.equal(pool.send().length, 0);
  assert.deepEqual(pool.list({project:'Demo'}).map(i => i.state), ['on owner’s to-do list','on owner’s to-do list']);
  pool.respond({id:lease.id, revision:1, type:'done', note:'He said yes.'});
  pool.respond({id:buy.id, revision:1, type:'done'});
  pool.send();
  assert.deepEqual(pool.inbox({project:'Demo'}).map(i => i.answer), [{type:'done', note:'He said yes.'}, {type:'done'}]);
  assert.throws(() => pool.respond({id:buy.id, revision:1, type:'option', value:'a'}));
  pool.close();
});

test('answers send themselves only after a quiet spell, and malformed packets change nothing', async () => {
  const pool = await openPool(':memory:');
  pool.update(packet({questions:[q('a')]}));
  answer(pool, 'a', 1000);
  assert.equal(pool.send({quietMs:500}, 1400).length, 0);
  assert.equal(pool.send({quietMs:500}, 1600).length, 1);
  for (const bad of [{questions:[q('b'), q('c', {options:['One']})]}, {questions:[q('b'), q('B')]}, {questions:[q('b', {key:'no spaces'})]}, {complete:true}, {project:'a"b'}, {address:'x&calc'}])
    assert.throws(() => pool.update(packet(bad)));
  assert.equal(pool.view().items.length, 1);
  pool.close();
});

test('the page API keeps other sites out and wakes the agent with its answers', async () => {
  const home = await mkdtemp(join(tmpdir(), 'qior-pool-'));
  const out = join(home, 'wake.txt');
  const pool = await openPool(home);
  const script = "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>require('fs').writeFileSync(process.argv[1],process.argv[2]+' '+s))";
  const {server, url} = await startServer({pool, home, port:0, wake:[process.execPath, '-e', script, out, '{address}']});
  try {
    pool.update(packet({questions:[q('a')]}));
    const item = only(pool);
    const post = (path, body, headers = {}) => fetch(url + path, {method:'POST', headers:{'Content-Type':'application/json', Origin:url, ...headers}, body:JSON.stringify(body)});
    const body = {id:item.id, revision:1, type:'option', value:'a'};
    assert.equal((await post('/api/respond', body, {Origin:'https://evil.example'})).status, 403);
    assert.equal((await post('/api/respond', body, {'Content-Type':'text/plain'})).status, 403);
    const rebound = await new Promise(done => request(url + '/api/state', {headers:{Host:'evil.example'}}, r => { r.resume(); done(r.statusCode); }).end());
    assert.equal(rebound, 403);
    assert.equal((await post('/api/respond', {...body, revision:9})).status, 409);
    assert.equal((await post('/api/respond', body)).status, 200);
    assert.equal((await post('/api/send', {project:'Demo'})).status, 200);
    let woken = '';
    for (let i = 0; i < 100 && !woken; i++) { await new Promise(r => setTimeout(r, 50)); woken = await readFile(out, 'utf8').catch(() => ''); }
    assert.match(woken, /^chat-1 .*sent 1 answer for Demo[\s\S]*inbox --project "Demo" --source "lead"/);
  } finally {
    await new Promise(done => { server.close(done); server.closeAllConnections(); });
    pool.close();
    await rm(home, {recursive:true, force:true, maxRetries:5, retryDelay:100});
  }
});

test('a copied skill runs the pool, and parallel agents do not lose writes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'qior-pool-cli-'));
  try {
    const installed = join(home, 'installed skill');
    await cp(fileURLToPath(new URL('../skills/qior/', import.meta.url)), installed, {recursive:true});
    const run = args => exec(process.execPath, [join(installed, 'scripts', 'pool.mjs'), ...args], {cwd:home, env:{...process.env, QIOR_HOME:join(home, 'pool')}});
    await Promise.all(Array.from({length:8}, async (_, i) => {
      await writeFile(join(home, `${i}.json`), JSON.stringify(packet({source:`agent ${i}`, questions:[q(`q${i}`)]})));
      const {stderr} = await run(['update', `${i}.json`]);
      assert.equal(stderr, '');
    }));
    assert.equal(JSON.parse((await run(['list', '--project', 'Demo'])).stdout).length, 8);
    const example = JSON.parse((await run(['update', join(installed, 'examples', 'pool.json')])).stdout);
    assert.equal(example.refused.length, 0);
    await assert.rejects(run(['wait', '--project', 'Demo', '--minutes', '0.001']), e => e.code === 3);
    await assert.rejects(run(['inbox']), e => e.code === 1 && /--project/.test(e.stderr));
  } finally { await rm(home, {recursive:true, force:true, maxRetries:5, retryDelay:100}); }
});

test('opening waits its turn while another agent is creating the pool', async () => {
  const home = await mkdtemp(join(tmpdir(), 'qior-pool-lock-'));
  const other = new DatabaseSync(join(home, 'pool.db'));
  other.exec('CREATE TABLE early(a); BEGIN IMMEDIATE; INSERT INTO early VALUES(1)');
  setTimeout(() => { other.exec('COMMIT'); other.close(); }, 200);
  (await openPool(home)).close();
});

test('text changes are approved line by line, listed as complete, and closed together', async () => {
  const pool = await openPool(':memory:');
  const edits = [{key:'a', where:'Title', old:'Hi', new:'Hello'}, {key:'b', where:'Tip', old:'Tap it', new:''}];
  pool.update(packet({questions:[], edits, complete:true}));
  assert.throws(() => pool.update(packet({edits:[{key:'c', where:'Same', old:'x', new:'x'}]})), /old and new are the same/);
  assert.throws(() => pool.update(packet({edits:[{key:'c', where:'Gone', new:'x'}]})), /old must be text/);
  for (const i of pool.view().items) pool.respond({id:i.id, revision:1, type:'option', value:'a'});
  pool.send({project:'Demo'});
  assert.deepEqual(pool.inbox({project:'Demo'}).map(i => [i.edit.new, i.answer.decision]), [['Hello','Use the new text'],['','Use the new text']]);
  assert.deepEqual(pool.update(packet({close:[{keys:['a','b'], note:'Shipped.'}]})).closed, ['a','b']);
  pool.close();
});

test('a pool from before agents had names still opens', async () => {
  const home = await mkdtemp(join(tmpdir(), 'qior-pool-old-'));
  const old = new DatabaseSync(join(home, 'pool.db'));
  old.exec("CREATE TABLE sources(project TEXT NOT NULL COLLATE NOCASE, source TEXT NOT NULL COLLATE NOCASE, address TEXT NOT NULL DEFAULT '', confirmed_at INTEGER, seen_at INTEGER, refresh_at INTEGER, wake_error TEXT NOT NULL DEFAULT '', PRIMARY KEY(project, source)); INSERT INTO sources(project,source) VALUES('Demo','lead')");
  old.close();
  const pool = await openPool(home);
  pool.update(packet({agent:'Demo chat'}));
  pool.update(packet());
  assert.equal(pool.view().sources[0].agent, 'Demo chat');
  pool.close();
});
