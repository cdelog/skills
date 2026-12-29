import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {browserLogic} from './render.mjs';

const CLI = fileURLToPath(new URL('./pool.mjs', import.meta.url));
const asset = name => readFile(new URL(`../assets/${name}`, import.meta.url), 'utf8');
const FILES = {'/style.css':['style.css','text/css'], '/pool.css':['pool.css','text/css'], '/shared.js':['shared.js','text/javascript'], '/pool.js':['pool.js','text/javascript']};
const HEADERS = {
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer', 'Cache-Control':'no-store'
};

// Agents' pages run their own scripts, but with no origin and no network. Pictures run nothing.
const FILE_POLICY = {
  page:"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data:; frame-ancestors 'self'",
  picture:"sandbox; default-src 'none'; style-src 'unsafe-inline'"
};

export async function readConfig(home) {
  let config;
  try { config = JSON.parse(await readFile(join(home, 'config.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw Error(`config.json: ${error.message}`); }
  if (config.wake !== undefined && !(Array.isArray(config.wake) && config.wake.length && config.wake.every(part => typeof part === 'string'))) throw Error('config.json: wake must be a command as a list of strings.');
  return config;
}

// Runs the owner's wake command with the message on stdin. No shell, so nothing in it is interpreted.
function runWake(command, address, message) {
  return new Promise(done => {
    const [file, ...args] = command.map(part => part.replaceAll('{address}', address));
    const child = spawn(file, args, {stdio:['pipe','ignore','pipe'], windowsHide:true, timeout:60_000});
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-400); });
    child.stdin.on('error', () => {});
    child.on('error', error => done(error.message));
    child.on('close', code => done(code === 0 ? '' : stderr.trim() || `exit code ${code}`));
    child.stdin.end(message);
  });
}

export function wakeMessage(reason, {project, source, count}) {
  const who = `--project "${project}" --source "${source}"`;
  return reason === 'answers'
    ? `[QIOR pool, automated notice] The owner sent ${count} answer${count === 1 ? '' : 's'} for ${project}. Read them with:\nnode "${CLI}" inbox ${who}\nAct on each one, then close it or reply in the pool so it leaves the inbox.`
    : `[QIOR pool, automated notice] The owner is about to answer questions for ${project}. Bring your list up to date: read your inbox, then send one update with "complete": true and only the questions that still need the owner. An empty list is a good answer. Do not add questions to fill it. See the list with:\nnode "${CLI}" list ${who}`;
}

// Waking an agent can take seconds, so nobody waits for it. A failure shows on the page.
export function wakeAgents(pool, command, reason, targets) {
  if (command) for (const t of targets) if (t.address) runWake(command, t.address, wakeMessage(reason, t))
    .then(error => pool.wakeResult(t, error)).catch(error => console.error(`QIOR pool: ${error.message}`));
}

export async function startServer({pool, home, port = 4747, allowHosts = [], quietMs = 120_000, wake}) {
  const config = await readConfig(home);
  const command = wake || config.wake;
  const hosts = new Set([...allowHosts, ...(config.allowHosts || [])].map(h => h.toLowerCase()));
  const notify = (reason, targets) => wakeAgents(pool, command, reason, targets);
  const localHost = host => /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(host.replace(/:\d+$/, ''));

  const handle = async (req, res) => {
    const send = (status, body, type = 'application/json') => { res.writeHead(status, {...HEADERS, 'Content-Type':`${type}; charset=utf-8`}); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
    // A page on another site can reach localhost, so the name and origin must both be ours.
    const host = (req.headers.host || '').toLowerCase();
    if (!localHost(host) && !hosts.has(host.replace(/:\d+$/, ''))) return send(403, {error:'This address is not allowed. Add it to allowHosts.'});
    const url = new URL(req.url, 'http://pool');
    if (req.method === 'GET') {
      const file = Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
      if (url.pathname === '/') return send(200, (await asset('pool.html')).replace('%%VIEWER%%', await asset('viewer.html')), 'text/html');
      if (url.pathname === '/logic.js') return send(200, await browserLogic(), 'text/javascript');
      if (file) return send(200, await asset(file[0]), file[1]);
      if (url.pathname === '/api/state') return send(200, {...pool.view(), canWake:!!command, quietMs});
      if (url.pathname === '/api/history') return send(200, pool.history());
      const hash = /^\/file\/([0-9a-f]{64})$/.exec(url.pathname)?.[1];
      const media = hash && pool.file(hash);
      if (media) {
        const page = media.type === 'text/html';
        res.writeHead(200, {...HEADERS, 'Content-Type':page ? 'text/html; charset=utf-8' : media.type, 'Content-Security-Policy':page ? FILE_POLICY.page : FILE_POLICY.picture, 'Cache-Control':'private, max-age=31536000, immutable'});
        return res.end(media.bytes);
      }
      if (url.pathname === '/favicon.ico') { res.writeHead(204, HEADERS); return res.end(); }
      return send(404, {error:'Not found.'});
    }
    if (req.method !== 'POST') return send(405, {error:'Use GET or POST.'});
    let origin = '';
    try { origin = new URL(req.headers.origin).host.toLowerCase(); } catch {}
    if (origin !== host || !/^application\/json\b/.test(req.headers['content-type'] || '')) return send(403, {error:'Only the pool page may do this.'});
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) { raw += chunk; if (raw.length > 200_000) return send(413, {error:'That is too long.'}); }
    const body = JSON.parse(raw || '{}');
    const project = typeof body.project === 'string' ? body.project : null;
    if (url.pathname === '/api/respond') pool.respond(body);
    else if (url.pathname === '/api/send') {
      if (!project) return send(400, {error:'Name a project.'});
      pool.send({project});
      notify('answers', pool.unread(project));
    }
    else if (url.pathname === '/api/refresh') notify('refresh', command ? pool.refreshTargets(project) : []);
    else return send(404, {error:'Not found.'});
    return send(200, {ok:true});
  };

  const server = createServer((req, res) => handle(req, res).catch(error => {
    if (res.headersSent) return res.end();
    res.writeHead(error.conflict ? 409 : 400, {...HEADERS, 'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({error:error.message}));
  }));
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', ready); });
  const timer = setInterval(() => {
    try { notify('answers', pool.send({quietMs})); }
    catch (error) { console.error(`QIOR pool: ${error.message}`); }
  }, Math.min(5000, Math.max(100, quietMs / 4)));
  server.on('close', () => clearInterval(timer));
  return {server, url:`http://127.0.0.1:${server.address().port}`};
}
