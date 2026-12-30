// The pool's state. Agents write through update(), the owner writes through respond().
// Neither can do the other's part, and an answer nobody has read is never overwritten.
import {mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join, dirname} from 'node:path';
import {validatePacket, answerRecords} from './logic.mjs';

export const poolHome = () => process.env.QIOR_HOME || join(homedir(), '.qior');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources(
  project TEXT NOT NULL COLLATE NOCASE, source TEXT NOT NULL COLLATE NOCASE,
  address TEXT NOT NULL DEFAULT '', confirmed_at INTEGER, seen_at INTEGER,
  refresh_at INTEGER, wake_error TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(project, source));
CREATE TABLE IF NOT EXISTS items(
  id INTEGER PRIMARY KEY, project TEXT NOT NULL COLLATE NOCASE, source TEXT NOT NULL COLLATE NOCASE,
  key TEXT NOT NULL COLLATE NOCASE, topic TEXT NOT NULL, kind TEXT NOT NULL, blocking INTEGER NOT NULL,
  body TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL, answer TEXT, sent_at INTEGER, read_at INTEGER,
  outcome TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, changed_at INTEGER NOT NULL,
  UNIQUE(project, key));
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, item INTEGER NOT NULL REFERENCES items(id), at INTEGER NOT NULL,
  type TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files(hash TEXT PRIMARY KEY, type TEXT NOT NULL, bytes BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS events_item ON events(item);
CREATE INDEX IF NOT EXISTS items_state ON items(state);`;

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._()+#-]{0,79}$/u;
const KEY = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const ADDRESS = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/;

const fail = message => { throw Error(message); };
const text = (value, label) => typeof value === 'string' && value.trim() ? value.trim() : fail(`${label} must be text.`);
const iso = ms => ms ? new Date(ms).toISOString() : null;

export function checkIdentity({project, source = 'main', address = ''}) {
  if (!NAME.test(project ?? '')) fail('project must be a plain name of up to 80 letters, digits, spaces or . _ ( ) + # -');
  if (!NAME.test(source)) fail('source must be a plain name of up to 80 letters, digits, spaces or . _ ( ) + # -');
  if (address && !ADDRESS.test(address)) fail('address may hold only letters, digits and : . _ -');
  return {project, source, address};
}

// Compared files are kept once each by content, so a question stays small however large its photos are.
function splitFiles(images) {
  const files = [];
  const entries = images.map(({src, html, ...entry}) => {
    const match = html === undefined && /^data:([^;]+);base64,/.exec(src);
    const file = match ? {type:match[1], bytes:Buffer.from(src.slice(match[0].length), 'base64')} : {type:'text/html', bytes:Buffer.from(html)};
    file.hash = createHash('sha256').update(file.type).update(file.bytes).digest('hex');
    files.push(file);
    return {...entry, file:file.hash, ...(match ? {} : {page:true})};
  });
  return {entries, files};
}

const EDIT_OPTIONS = ['Use the new text', 'Keep the old text'];

function questionBody(q) {
  if (q.kind === 'task') {
    return {task:text(q.task, `${q.key}: task`), detail:q.detail ? text(q.detail, `${q.key}: detail`) : ''};
  }
  if (q.kind === 'edit') {
    const words = name => typeof q[name] === 'string' ? q[name].trim() : fail(`${q.key}: ${name} must be text. Use "" for nothing.`);
    const edit = {old:words('old'), new:words('new')};
    if (edit.old === edit.new) fail(`${q.key}: old and new are the same.`);
    return {question:text(q.where, `${q.key}: where`), implications:q.why ? text(q.why, `${q.key}: why`) : '', options:EDIT_OPTIONS, edit};
  }
  try {
    const packet = validatePacket({id:'pool', revision:1, title:'Pool', questions:[{...q, id:'1', kind:q.kind || 'question'}]});
    const {id, kind, ...body} = packet.questions[0];
    return body;
  } catch (error) {
    return fail(`${q.key}: ${error.message.replace(/^Question 1:?\s*/, '')}`);
  }
}

function withFiles(body) {
  const {entries, files} = splitFiles(body.images || []);
  return {body:body.images ? {...body, images:entries} : body, files};
}

export async function openPool(home = poolHome()) {
  // node:sqlite still announces itself as experimental on some releases; keep that off agents' stderr.
  const emit = process.emitWarning;
  process.emitWarning = (warning, ...rest) => /SQLite/i.test(String(warning)) ? undefined : emit.call(process, warning, ...rest);
  const {DatabaseSync} = await import('node:sqlite').catch(() => fail('The pool needs Node.js 22.13 or later.'));
  const path = home === ':memory:' ? home : join(home, 'pool.db');
  if (path !== ':memory:') mkdirSync(dirname(path), {recursive:true, mode:0o700});
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=10000; PRAGMA foreign_keys=ON;');
  // SQLite ignores the busy timeout while a new file switches to WAL, so agents that arrive together take turns here.
  for (let tries = 0; ; tries++) {
    try {
      if (path !== ':memory:') db.exec('PRAGMA journal_mode=WAL;');
      db.exec(SCHEMA);
      // Pools made before agents had names.
      if (!db.prepare('PRAGMA table_info(sources)').all().some(column => column.name === 'agent')) db.exec("ALTER TABLE sources ADD COLUMN agent TEXT NOT NULL DEFAULT ''");
      break;
    } catch (error) {
      if (tries >= 100 || !/locked|busy/i.test(error.message)) { db.close(); throw error; }
      await new Promise(done => setTimeout(done, 20 + Math.random() * 60));
    }
  }
  return new Pool(db);
}

class Pool {
  constructor(db) { this.db = db; }
  close() { this.db.close(); }
  all(sql, ...args) { return this.db.prepare(sql).all(...args); }
  get(sql, ...args) { return this.db.prepare(sql).get(...args); }
  run(sql, ...args) { return this.db.prepare(sql).run(...args); }

  tx(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  log(item, type, body, at) {
    this.run('INSERT INTO events(item,at,type,body) VALUES(?,?,?,?)', item, at, type, JSON.stringify(body));
  }

  // One packet from an agent: add or reword questions, reply to follow-ups, close what is settled.
  // Malformed packets change nothing. An item that would trample the owner is refused by itself.
  update(packet, now = Date.now()) {
    if (!packet || typeof packet !== 'object') fail('Supply a pool packet.');
    const {project, source, address} = checkIdentity(packet);
    const agent = packet.agent ? text(packet.agent, 'agent').slice(0, 80) : '';
    const list = name => packet[name] === undefined ? [] : Array.isArray(packet[name]) ? packet[name] : fail(`${name} must be a list.`);
    const seen = new Set();
    const keyed = entry => KEY.test(entry?.key ?? '') ? entry.key : fail('Each item needs a key such as "login-provider": letters, digits, dots, dashes or underscores.');
    const asks = [...list('questions'), ...list('edits').map(e => ({...e, kind:'edit'})), ...list('tasks').map(t => ({...t, kind:'task'}))].map(q => {
      const key = keyed(q);
      if (seen.has(key.toLowerCase())) fail(`${key} appears twice.`);
      seen.add(key.toLowerCase());
      return {key, topic:q.topic ? text(q.topic, `${key}: topic`) : 'General', kind:['task', 'edit'].includes(q.kind) ? q.kind : 'question', blocking:q.blocking === true ? 1 : 0,
        ...withFiles(questionBody(q)), reply:q.reply ? text(q.reply, `${key}: reply`) : ''};
    });
    const replies = list('replies').map(r => ({key:keyed(r), text:text(r.text, `${r.key}: text`)}));
    const closes = list('close').flatMap(c => (Array.isArray(c?.keys) ? c.keys : [c?.key]).map(key => ({key:keyed({key}), note:text(c.note, `${key}: note`), withdrawn:c.withdrawn === true})));
    if (packet.complete !== undefined && typeof packet.complete !== 'boolean') fail('complete must be true or false.');
    if (packet.complete && !Array.isArray(packet.questions)) fail('complete needs questions, and edits if you have any: the full list you still have open, or [] for none.');

    return this.tx(() => {
      const result = {added:[], changed:[], unchanged:[], replied:[], closed:[], withdrawn:[], refused:[]};
      const refuse = (key, why) => result.refused.push({key, why});
      const find = key => this.get('SELECT * FROM items WHERE project=? AND key=?', project, key);
      const unread = item => item.state === 'answered' && !item.read_at;
      const UNREAD = 'The owner has answered this and you have not read it. Run inbox, then decide.';
      this.run(`INSERT INTO sources(project,source,address,seen_at,agent) VALUES(?,?,?,?,?)
        ON CONFLICT DO UPDATE SET seen_at=excluded.seen_at, address=CASE excluded.address WHEN '' THEN address ELSE excluded.address END,
        agent=CASE excluded.agent WHEN '' THEN agent ELSE excluded.agent END`, project, source, address, now, agent);

      const reply = (item, message) => {
        this.log(item.id, 'reply', {text:message}, now);
        if (item.state === 'answered') this.run("UPDATE items SET state=CASE kind WHEN 'task' THEN 'todo' ELSE 'open' END, answer=NULL, sent_at=NULL, read_at=NULL, changed_at=? WHERE id=?", now, item.id);
        else this.run('UPDATE items SET changed_at=? WHERE id=?', now, item.id);
        result.replied.push(item.key);
      };

      for (const q of asks) {
        const item = find(q.key);
        for (const f of q.files) this.run('INSERT OR IGNORE INTO files VALUES(?,?,?)', f.hash, f.type, f.bytes);
        const body = JSON.stringify(q.body);
        if (!item) {
          const {lastInsertRowid} = this.run('INSERT INTO items(project,source,key,topic,kind,blocking,body,state,created_at,changed_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
            project, source, q.key, q.topic, q.kind, q.blocking, body, q.kind === 'task' ? 'todo' : 'open', now, now);
          this.log(lastInsertRowid, 'asked', {}, now);
          if (q.reply) this.log(lastInsertRowid, 'reply', {text:q.reply}, now);
          result.added.push(q.key);
          continue;
        }
        if ((item.kind === 'task') !== (q.kind === 'task')) { refuse(q.key, 'This key is already used for a different kind of item.'); continue; }
        const same = item.body === body && item.kind === q.kind;
        if (item.state === 'closed') { refuse(q.key, `Already closed: ${item.outcome} Ask again under a new key if it is a new question.`); continue; }
        if (unread(item) && (!same || q.reply)) { refuse(q.key, UNREAD); continue; }
        this.run('UPDATE items SET source=?, topic=?, blocking=? WHERE id=?', source, q.topic, q.blocking, item.id);
        if (!same) {
          this.log(item.id, 'changed', {before:{...JSON.parse(item.body), images:undefined}}, now);
          this.run('UPDATE items SET body=?, kind=?, revision=revision+1, changed_at=? WHERE id=?', body, q.kind, now, item.id);
          if (item.state === 'answered') this.run("UPDATE items SET state=CASE kind WHEN 'task' THEN 'todo' ELSE 'open' END, answer=NULL, sent_at=NULL, read_at=NULL WHERE id=?", item.id);
          result.changed.push(q.key);
        } else if (!q.reply) result.unchanged.push(q.key);
        if (q.reply) reply(find(q.key), q.reply);
      }

      for (const r of replies) {
        const item = find(r.key);
        if (!item) refuse(r.key, 'No such item.');
        else if (item.state === 'closed') refuse(r.key, 'Already closed.');
        else if (unread(item)) refuse(r.key, UNREAD);
        else reply(item, r.text);
      }

      const close = (item, note, withdrawn) => {
        this.run("UPDATE items SET state='closed', outcome=?, changed_at=? WHERE id=?", note, now, item.id);
        this.log(item.id, withdrawn ? 'withdrawn' : 'closed', {note}, now);
        result[withdrawn ? 'withdrawn' : 'closed'].push(item.key);
      };
      for (const c of closes) {
        const item = find(c.key);
        if (!item) refuse(c.key, 'No such item.');
        else if (item.state === 'closed') refuse(c.key, 'Already closed.');
        else if (unread(item)) refuse(c.key, UNREAD);
        else if (item.state === 'todo' && !c.withdrawn && this.get("SELECT 1 FROM events WHERE item=? AND type='started'", item.id)) close(item, c.note, false);
        else if (item.state !== 'answered' && !c.withdrawn) refuse(c.key, 'The owner has no answer here. Set withdrawn to true if the question no longer matters.');
        else close(item, c.note, item.state !== 'answered');
      }

      if (packet.complete) {
        for (const item of this.all("SELECT * FROM items WHERE project=? AND source=? AND kind!='task' AND state IN ('open','later')", project, source).filter(i => !seen.has(i.key.toLowerCase()))) {
          // A question the owner reopened stays until the agent deals with it by name.
          if (this.get('SELECT type FROM events WHERE item=? ORDER BY id DESC LIMIT 1', item.id).type === 'reopened') { refuse(item.key, 'The owner reopened this. Reword it, reply to it, or withdraw it by key with a reason.'); continue; }
          if (!replies.some(r => r.key.toLowerCase() === item.key.toLowerCase())) close(item, 'No longer on the agent’s list.', true);
        }
        this.run('UPDATE sources SET confirmed_at=?, refresh_at=NULL WHERE project=? AND source=?', now, project, source);
      }
      return result;
    });
  }

  thread(id) {
    return this.all('SELECT at,type,body FROM events WHERE item=? ORDER BY id', id).map(e => ({at:e.at, type:e.type, ...JSON.parse(e.body)}));
  }

  // What waits on the agent. Items stay here until the agent closes, rewords or replies to them,
  // so a session that dies halfway loses nothing.
  inbox({project, source}, {mark = true, now = Date.now()} = {}) {
    checkIdentity({project, source});
    return this.tx(() => {
      const rows = this.all(`SELECT * FROM items WHERE project=? AND (? IS NULL OR source=?) AND state='answered' AND sent_at IS NOT NULL ORDER BY sent_at,id`, project, source ?? null, source ?? null);
      if (mark) for (const row of rows) if (!row.read_at) this.run('UPDATE items SET read_at=? WHERE id=?', now, row.id);
      return rows.map(row => {
        const {images, ...body} = JSON.parse(row.body);
        return {key:row.key, topic:row.topic, ...body, answer:JSON.parse(row.answer), askedAt:iso(row.created_at), answeredAt:iso(row.sent_at), new:!row.read_at,
          thread:this.thread(row.id).filter(e => ['reply','answered'].includes(e.type)).map(({at, type, text:reply, answer}) => type === 'reply' ? {at:iso(at), agent:reply} : {at:iso(at), owner:answer})};
      });
    });
  }

  list({project, source}) {
    checkIdentity({project, source});
    return this.all("SELECT * FROM items WHERE project=? AND (? IS NULL OR source=?) AND state!='closed' ORDER BY id", project, source ?? null, source ?? null).map(row => {
      const body = JSON.parse(row.body);
      return {key:row.key, source:row.source, topic:row.topic, kind:row.kind, text:body.question || body.task, blocking:!!row.blocking,
        state:row.state === 'answered' ? (row.read_at ? 'read by agent' : row.sent_at ? 'answer waiting for agent' : 'owner is answering') : ({open:'waiting on owner', later:'owner will decide later', todo:'on owner’s to-do list'})[row.state],
        askedAt:iso(row.created_at), changedAt:iso(row.changed_at)};
    });
  }

  // The page's whole view. Compared files are fetched one at a time through file().
  view() {
    const items = this.all("SELECT * FROM items WHERE state!='closed' ORDER BY id").map(row => {
      const body = JSON.parse(row.body);
      return {id:row.id, project:row.project, source:row.source, key:row.key, topic:row.topic, kind:row.kind, blocking:!!row.blocking, revision:row.revision,
        state:row.state, sent:!!row.sent_at, read:!!row.read_at, answer:row.answer ? JSON.parse(row.answer) : null, createdAt:row.created_at, changedAt:row.changed_at,
        ...body, images:(body.images || []).map(({file, ...entry}) => ({...entry, src:`/file/${file}`})), thread:this.thread(row.id)};
    });
    return {items, sources:this.all('SELECT project,source,agent,address!=\'\' AS wakes,confirmed_at AS confirmedAt,refresh_at AS refreshAt,wake_error AS wakeError FROM sources ORDER BY project,source')};
  }

  history(limit = 300) {
    return this.all("SELECT * FROM items WHERE state='closed' ORDER BY changed_at DESC, id DESC LIMIT ?", limit).map(row => ({
      id:row.id, project:row.project, topic:row.topic, kind:row.kind, text:JSON.parse(row.body).question || JSON.parse(row.body).task, revision:row.revision,
      options:JSON.parse(row.body).options || [], answer:row.answer ? JSON.parse(row.answer) : null, outcome:row.outcome, closedAt:row.changed_at, thread:this.thread(row.id)}));
  }

  // The owner wants to work on a to-do now. What the agent needs to hear, or an error if it can't be told.
  startable(id) {
    const item = this.get('SELECT * FROM items WHERE id=?', Number(id));
    if (item?.state !== 'todo') throw Object.assign(Error('This is no longer on your to-do list.'), {conflict:true});
    const body = JSON.parse(item.body);
    return {project:item.project, source:item.source, address:this.address(item.project, item.source), key:item.key, task:body.task || body.question, detail:body.detail || body.implications || ''};
  }

  started(id, note = '', now = Date.now()) { this.log(Number(id), 'started', {note}, now); }

  file(hash) { return this.get('SELECT type,bytes FROM files WHERE hash=?', hash); }

  // The owner's side. The revision is the one on their screen, so an answer can never land on
  // a question that was reworded or withdrawn while they were reading it.
  respond({id, revision, type, value, note = ''}, now = Date.now()) {
    return this.tx(() => {
      const item = this.get('SELECT * FROM items WHERE id=?', Number(id)) || fail('That question is gone.');
      if (typeof note !== 'string') fail('The note must be text.');
      const set = (state, answer = null) => this.run('UPDATE items SET state=?, answer=?, sent_at=NULL, read_at=NULL, changed_at=? WHERE id=?', state, answer && JSON.stringify(answer), now, item.id);
      const conflict = message => { throw Object.assign(Error(message), {conflict:true}); };
      const isTask = item.kind === 'task';
      if (type === 'reopen') {
        if (!isTask && item.state === 'todo' || ['answered','later','closed'].includes(item.state)) {
          if (item.sent_at || item.state === 'closed') this.log(item.id, 'reopened', {}, now);
          set(isTask ? 'todo' : 'open');
        }
        return;
      }
      if (item.state === 'closed') conflict(`This was closed while you were reading. ${item.outcome}`);
      if (item.revision !== revision) conflict('This question changed while you were reading. Your answer was not saved. Read the new version first.');
      if (item.sent_at) conflict('This answer has already gone to the agent. Use Change answer first.');
      if (type === 'later' && !isTask) return void set('later');
      if (type === 'todo' && !isTask) {
        if (note.trim()) this.log(item.id, 'todo', {note:note.trim()}, now);
        return void set('todo');
      }
      if (type === 'done' && item.state === 'todo') return void set('answered', {type:'done', ...(note.trim() ? {note:note.trim()} : {})});
      if (isTask || !['option','custom','clarify'].includes(type)) fail('That response does not fit this item.');
      const {id:_, question, ...answer} = answerRecords({questions:[{id:'1', ...JSON.parse(item.body)}]}, {1:{type, value, note}})[0];
      set('answered', answer);
    });
  }

  // Answers stay editable until they are sent: by the button, or once the owner has been quiet for a while.
  send({project = null, quietMs = 0} = {}, now = Date.now()) {
    return this.tx(() => {
      const projects = this.all("SELECT project, MAX(changed_at) AS last FROM items WHERE state='answered' AND sent_at IS NULL AND (? IS NULL OR project=?) GROUP BY project", project, project)
        .filter(p => now - p.last >= quietMs);
      const batches = new Map();
      for (const p of projects) for (const item of this.all("SELECT * FROM items WHERE project=? AND state='answered' AND sent_at IS NULL ORDER BY id", p.project)) {
        this.run('UPDATE items SET sent_at=? WHERE id=?', now, item.id);
        this.log(item.id, 'answered', {answer:JSON.parse(item.answer)}, now);
        const id = JSON.stringify([item.project, item.source]);
        batches.set(id, (batches.get(id) || 0) + 1);
      }
      return [...batches].map(([id, count]) => { const [p, source] = JSON.parse(id); return {project:p, source, count, address:this.address(p, source)}; });
    });
  }

  address(project, source) { return this.get('SELECT address FROM sources WHERE project=? AND source=?', project, source)?.address || ''; }

  // Agents whose sent answers nobody has read yet, for a second try at waking them.
  unread(project) {
    return this.all("SELECT source, COUNT(*) AS count FROM items WHERE project=? AND state='answered' AND sent_at IS NOT NULL AND read_at IS NULL GROUP BY source", project)
      .map(r => ({project, source:r.source, count:r.count, address:this.address(project, r.source)}));
  }

  refreshTargets(project = null, now = Date.now()) {
    return this.tx(() => {
      const targets = this.all("SELECT project,source,address FROM sources WHERE address!='' AND (? IS NULL OR project=?) AND COALESCE(refresh_at,0)<?", project, project, now - 10*60*1000);
      for (const t of targets) this.run('UPDATE sources SET refresh_at=? WHERE project=? AND source=?', now, t.project, t.source);
      return targets;
    });
  }

  wakeResult({project, source}, error = '') {
    this.run('UPDATE sources SET wake_error=?, refresh_at=CASE ? WHEN \'\' THEN refresh_at ELSE NULL END WHERE project=? AND source=?', error, error, project, source);
  }
}
