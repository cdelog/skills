#!/usr/bin/env node
import {readFile} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {parseArgs} from 'node:util';
import {embedFiles} from './render.mjs';
import {openPool, poolHome} from './pool-store.mjs';

const help = `QIOR pool, one live list of the questions your agents have for you.
Requires Node.js 22.13 or later.

For agents:
  node pool.mjs update packet.json            Add, reword, reply to, close or confirm questions. Use - for stdin.
  node pool.mjs inbox --project P [--source S] Read the owner's answers. They stay until you close or reply.
  node pool.mjs list  --project P [--source S] See everything still open and whose turn it is.
  node pool.mjs wait  --project P [--source S] [--minutes 60]
                                              Block until an answer arrives. Exits 3 if none does.

For the owner:
  node pool.mjs serve [--port 4747] [--allow-host name]
                                              Open the page where you answer. Only this computer can reach it.

The pool lives in ~/.qior, or in QIOR_HOME. Nothing leaves this computer.`;

let pool;
try {
  const {values, positionals:[command, file, ...extra]} = parseArgs({allowPositionals:true, options:{
    project:{type:'string'}, source:{type:'string'}, minutes:{type:'string'}, port:{type:'string'}, 'allow-host':{type:'string', multiple:true}, help:{type:'boolean', short:'h'}}});
  const print = value => console.log(JSON.stringify(value, null, 2));
  if (values.help || !command) console.log(help);
  else {
    if (!['update','inbox','list','wait','serve'].includes(command)) throw Error(`Unknown command: ${command}. Use --help.`);
    if (extra.length || (file && command !== 'update')) throw Error('Unexpected arguments. Use --help.');
    if (['inbox','list','wait'].includes(command) && !values.project) throw Error('Supply --project.');
    if (command === 'update') {
      if (!file) throw Error('Supply a packet JSON file, or - for stdin.');
      let raw = '';
      if (file === '-') { process.stdin.setEncoding('utf8'); for await (const chunk of process.stdin) raw += chunk; }
      else raw = await readFile(resolve(file), 'utf8');
      const packet = JSON.parse(raw.replace(/^\uFEFF/, ''));
      const warnings = await embedFiles(Array.isArray(packet?.questions) ? packet.questions : [], file === '-' ? process.cwd() : dirname(resolve(file)));
      pool = await openPool();
      const result = pool.update(packet);
      print({...result, ...(warnings.length ? {warnings} : {})});
      if (result.refused.length) { console.error(`QIOR pool: ${result.refused.length} refused. See "refused" for why. The rest was saved.`); process.exitCode = 2; }
    } else {
      pool = await openPool();
      if (command === 'inbox') print(pool.inbox(values));
      if (command === 'list') print(pool.list(values));
      if (command === 'wait') {
        const minutes = Number(values.minutes ?? 60);
        if (!(minutes > 0)) throw Error('--minutes must be a positive number.');
        const end = Date.now() + minutes * 60_000;
        let fresh = [];
        while (!(fresh = pool.inbox(values, {mark:false}).filter(item => item.new)).length && Date.now() < end) await new Promise(r => setTimeout(r, 2000));
        if (fresh.length) print(pool.inbox(values));
        else { console.error('QIOR pool: no answers yet.'); process.exitCode = 3; }
      }
      if (command === 'serve') {
        const port = Number(values.port ?? 4747);
        if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('--port must be a port number.');
        const {startServer} = await import('./pool-server.mjs');
        const {url} = await startServer({pool, home:poolHome(), port, allowHosts:values['allow-host'] || []});
        console.log(JSON.stringify({url}));
        pool = null; // the server keeps it open
      }
    }
  }
} catch (error) {
  console.error(`QIOR pool: ${error.message}`);
  process.exitCode = 1;
} finally {
  pool?.close();
}
