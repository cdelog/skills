#!/usr/bin/env node
// Shows the pool's questions inside a chat, for apps that support MCP Apps (https://github.com/modelcontextprotocol/ext-apps).
// Speaks MCP over stdio with no dependencies. It opens no port: the pool file is the only thing it touches.
import {readFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {browserLogic} from './render.mjs';
import {openPool, poolHome} from './pool-store.mjs';
import {readConfig, wakeAgents} from './pool-server.mjs';

const APP = 'ui://qior/questions';
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const FILE_LIMIT = 8 * 1024 * 1024;
const asset = name => readFile(new URL(`../assets/${name}`, import.meta.url), 'utf8');

const text = {type:'string'};
const project = {...text, description:'The project name used in the pool.'};
const TOOLS = [
  {name:'show_questions', title:'Show QIOR questions',
    description:'Show the user the questions waiting for them in the QIOR pool, inside this chat, where they can compare files and answer. Use it when they ask to see or answer their questions. Add the questions to the pool first. After calling it, end your turn: do not repeat the questions, and never answer them yourself. A notice arrives when the user sends answers.',
    inputSchema:{type:'object', properties:{project, keys:{type:'array', items:text, description:'Show only these questions. Leave out for all of them.'}}, required:['project']},
    annotations:{readOnlyHint:true, openWorldHint:false}, _meta:{ui:{resourceUri:APP}}},
  // The rest are for the page. visibility keeps them out of the agent's tool list.
  {name:'read_questions', title:'Read QIOR questions', description:'For the question page only.',
    inputSchema:{type:'object', properties:{project, keys:{type:'array', items:text}}, required:['project']}, annotations:{readOnlyHint:true, openWorldHint:false}, _meta:{ui:{visibility:['app']}}},
  {name:'read_file', title:'Load a compared file', description:'For the question page only.',
    inputSchema:{type:'object', properties:{hash:text}, required:['hash']}, annotations:{readOnlyHint:true, openWorldHint:false}, _meta:{ui:{visibility:['app']}}},
  {name:'send_answers', title:'save and send your answers', description:'For the question page only. The user alone answers.',
    inputSchema:{type:'object', properties:{project, answers:{type:'array', minItems:1, items:{type:'object'}}}, required:['project', 'answers']},
    annotations:{readOnlyHint:false, destructiveHint:false, openWorldHint:false}, _meta:{ui:{visibility:['app']}}}
];

export async function appHTML() {
  const [template, style, pool, css, viewer, logic, shared, app] = await Promise.all([...['chat.html','style.css','pool.css','chat.css','viewer.html'].map(asset), browserLogic(), asset('shared.js'), asset('chat.js')]);
  return template.replace(/%%(STYLE|VIEWER|SCRIPT)%%/g, (_, part) => ({STYLE:style + pool + css, VIEWER:viewer, SCRIPT:[logic, shared, app].join('\n')})[part]);
}

export function questionsFor(pool, {project, keys}) {
  if (typeof project !== 'string' || !project.trim()) throw Error('Name a project.');
  const wanted = Array.isArray(keys) && keys.length ? new Set(keys.map(key => String(key).toLowerCase())) : null;
  const {items, sources} = pool.view();
  const mine = items.filter(i => i.project.toLowerCase() === project.trim().toLowerCase());
  if (!mine.length && !sources.some(s => s.project.toLowerCase() === project.trim().toLowerCase())) throw Error(`No project called ${project}. The pool has: ${[...new Set(sources.map(s => s.project))].join(', ') || 'none yet'}.`);
  const questions = mine.filter(i => i.kind !== 'task' && (!wanted || wanted.has(i.key.toLowerCase())) && (i.state === 'open' || (i.state === 'answered' && !i.sent && i.answer.type !== 'done')))
    .sort((a, b) => b.blocking - a.blocking || a.topic.localeCompare(b.topic) || a.id - b.id)
    .map(({id, key, topic, blocking, revision, question, implications, options, recommended, considerB, edit, images, answer, thread}) =>
      ({id, key, topic, blocking, revision, question, implications, options, recommended, considerB, edit, images, answer, thread:thread.filter(e => ['reply','answered'].includes(e.type))}));
  return {project:mine[0]?.project ?? project.trim(), questions};
}

export function sendAnswers(pool, {project, answers}) {
  if (!Array.isArray(answers) || !answers.length) throw Error('There are no answers to send.');
  const {project:name, questions} = questionsFor(pool, {project});
  const saved = [], refused = [];
  for (const a of answers) {
    try {
      if (!questions.some(q => q.id === a?.id)) throw Error('This question was settled or withdrawn while you were reading.');
      pool.respond({id:a.id, revision:a.revision, type:a.type, value:a.option, note:a.note ?? ''});
      saved.push(a.id);
    } catch (error) { refused.push({id:a?.id, why:error.message}); }
  }
  if (saved.length) pool.send({project:name});
  return {project:name, saved, refused};
}

export function makeHandler({pool, home}) {
  const call = async (name, args = {}) => {
    if (name === 'show_questions') {
      const shown = questionsFor(pool, args), n = shown.questions.length;
      return {content:[{type:'text', text:n ? `Showing ${n} question${n === 1 ? '' : 's'} for ${shown.project}. End your turn now. If the user says nothing appeared, their app does not support in-chat pages: run pool.mjs serve and give them its address.` : `${shown.project} has no open questions for the user.`}], structuredContent:shown};
    }
    if (name === 'read_questions') { const shown = questionsFor(pool, args); return {content:[{type:'text', text:`${shown.questions.length} open`}], structuredContent:shown}; }
    if (name === 'read_file') {
      const file = /^[0-9a-f]{64}$/.test(args.hash) && pool.file(args.hash);
      if (!file) throw Error('That file is gone.');
      if (file.bytes.length > FILE_LIMIT) throw Error('Too large to show in the chat. Open the pool page to see it.');
      const bytes = Buffer.from(file.bytes);
      return {content:[{type:'text', text:file.type}], structuredContent:file.type === 'text/html' ? {html:bytes.toString('utf8')} : {src:`data:${file.type};base64,${bytes.toString('base64')}`}};
    }
    if (name === 'send_answers') {
      const result = sendAnswers(pool, args);
      const {wake} = await readConfig(home).catch(() => ({}));
      if (result.saved.length) wakeAgents(pool, wake, 'answers', pool.unread(result.project));
      return {content:[{type:'text', text:`${result.saved.length} sent`}], structuredContent:result};
    }
    throw Object.assign(Error(`Unknown tool: ${name}`), {code:-32602});
  };
  const methods = {
    initialize:params => ({protocolVersion:VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0], capabilities:{tools:{}, resources:{}}, serverInfo:{name:'qior', version:'0.1.0'}}),
    ping:() => ({}),
    'tools/list':() => ({tools:TOOLS}),
    'tools/call':params => call(params?.name, params?.arguments).catch(error => { if (error.code) throw error; return {isError:true, content:[{type:'text', text:error.message}]}; }),
    'resources/list':() => ({resources:[{uri:APP, name:'QIOR questions', mimeType:'text/html;profile=mcp-app'}]}),
    'resources/read':async params => {
      if (params?.uri !== APP) throw Object.assign(Error('No such resource.'), {code:-32002});
      return {contents:[{uri:APP, mimeType:'text/html;profile=mcp-app', text:await appHTML(), _meta:{ui:{prefersBorder:false}}}]};
    }
  };
  // Returns the reply, or nothing for a notification.
  return async message => {
    const {id, method, params} = message ?? {};
    if (id === undefined || typeof method !== 'string') return;
    try {
      if (!Object.hasOwn(methods, method)) throw Object.assign(Error(`Method not found: ${method}`), {code:-32601});
      return {jsonrpc:'2.0', id, result:await methods[method](params)};
    } catch (error) { return {jsonrpc:'2.0', id, error:{code:error.code ?? -32603, message:error.message}}; }
  };
}

if (import.meta.main ?? process.argv[1]?.endsWith('pool-mcp.mjs')) {
  const pool = await openPool();
  const handle = makeHandler({pool, home:poolHome()});
  createInterface({input:process.stdin}).on('line', async line => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return void process.stdout.write('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}\n'); }
    const reply = await handle(message);
    if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
  });
}
