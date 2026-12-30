// The question page inside a chat. The chat app sits between this page and the pool, and may ask the user
// to confirm each change, so picks stay here until one Send saves them all.
let shown = {project:'', questions:[]}, scope = {}, theme = '', nextId = 1, busy = false;
const calls = new Map(), picks = new Map(), files = new Map(), outcome = new Map();

const post = message => parent.postMessage({jsonrpc:'2.0', ...message}, '*');
const request = (method, params) => new Promise((done, failed) => { const id = nextId++; calls.set(id, {done, failed}); post({id, method, params}); });
async function tool(name, args) {
  const result = await request('tools/call', {name, arguments:args});
  if (result.isError) throw Error(result.content?.[0]?.text || 'That did not work.');
  return result.structuredContent;
}

addEventListener('message', event => {
  const m = event.data;
  if (event.source !== parent || m?.jsonrpc !== '2.0') return;
  if (m.method === undefined) {
    const call = calls.get(m.id);
    calls.delete(m.id);
    return void (m.error ? call?.failed(Error(m.error.message)) : call?.done(m.result));
  }
  if (m.method === 'ui/notifications/tool-input') { scope = m.params?.arguments || {}; }
  if (m.method === 'ui/notifications/tool-result') start(m.params);
  if (m.method === 'ui/notifications/host-context-changed') paint(m.params);
  if (m.method === 'ui/resource-teardown' || m.method === 'ping') post({id:m.id, result:{}});
});

function paint(context) {
  if (context?.theme && context.theme !== theme) document.documentElement.style.colorScheme = theme = context.theme;
}
const say = message => { $('#status').textContent = message; };

async function start(result) {
  if (result?.isError || !result?.structuredContent) { $('#view').innerHTML = `<p class="muted">${esc(result?.content?.[0]?.text || 'The questions could not be loaded.')}</p>`; return; }
  shown = result.structuredContent;
  draw();
  // The chat keeps this page for good, so check what is still open now.
  try {
    const now = await tool('read_questions', {...scope, project:shown.project});
    if (JSON.stringify(now) !== JSON.stringify(shown)) { shown = now; draw(); }
  } catch {}
}

const letterOf = i => String.fromCharCode(97 + i);
const MODES = {custom:['Your answer', 'Write the answer you want the agent to use'], clarify:['What do you need to know first?', 'The agent replies on this question']};
const pickOf = q => picks.get(q.id) ?? (q.answer ? {type:q.answer.type, option:q.answer.option, note:q.answer.note ?? (q.answer.type === 'custom' ? q.answer.decision : q.answer.questionForAgent) ?? '', saved:true} : {});
const ready = q => { const p = picks.get(q.id); return p && (p.type === 'option' || (p.type && p.note?.trim())); };

function threadHTML(q) {
  const said = e => e.type === 'reply' ? ['The agent replied', e.text] : e.answer.type === 'clarify' ? ['You asked', e.answer.questionForAgent, 'you'] : ['You answered', e.answer.decision || e.answer.note || 'Done.', 'you'];
  return q.thread.length ? `<ol class="thread">${q.thread.map(said).map(([who, words, cls = '']) => `<li class="${cls}"><b>${who}</b><span class="said">${linkedText(words)}</span></li>`).join('')}</ol>` : '';
}

const withFiles = q => ({...q, images:q.images.map(image => ({...image, ...files.get(image.src)}))});

function controlsHTML(q) {
  const pick = pickOf(q), mode = MODES[pick.type];
  return `<div class="options">${q.options.map((option, i) => `<button class="option" data-act="option" data-value="${letterOf(i)}" aria-pressed="${pick.type === 'option' && pick.option === letterOf(i)}"><span class="letter">${letterOf(i)}</span><span>${linkedText(option)}${i === 0 && q.recommended ? '<span class="recommend-tag">Recommended</span>' : ''}${i === 1 && q.considerB ? `<span class="consider-b">Consider (b) because ${esc(q.considerB)}</span>` : ''}</span></button>`).join('')}</div>
    ${pick.type === 'option' ? '' : `<div class="actions">${[['custom', 'Custom answer'], ['clarify', 'Ask first']].map(([type, label]) => `<button class="special" data-act="mode" data-value="${type}" aria-pressed="${pick.type === type}">${label}</button>`).join('')}</div>`}
    ${pick.type ? `<label class="note-label" for="note-${q.id}">${mode?.[0] ?? 'Optional note'}</label><textarea class="note" id="note-${q.id}" placeholder="${mode?.[1] ?? 'Add context if it will change what the agent does'}">${esc(pick.note ?? '')}</textarea>` : ''}
    ${outcome.has(q.id) ? `<p class="warn">${esc(outcome.get(q.id))}</p>` : ''}`;
}

function draw() {
  const sent = shown.sent || 0;
  $('#view').innerHTML = shown.questions.map(q => `<article class="question" data-id="${q.id}"><div class="meta">${q.blocking ? '<strong>Blocking work</strong>' : ''}<span>${esc(q.topic)}</span></div>
    <h2>${esc(q.question)}</h2><p class="implications">${linkedText(q.implications)}</p>${threadHTML(q)}${q.edit ? `<div class="old">${q.edit.old ? `<del>${esc(q.edit.old)}</del>` : '<i>Nothing today</i>'}</div><div class="new">${q.edit.new ? esc(q.edit.new) : '<i>Remove it</i>'}</div>` : ''}<div class="files"></div><div class="controls">${controlsHTML(q)}</div></article>`).join('')
    || `<p class="muted">${sent ? 'All sent. ' : ''}Nothing in ${esc(shown.project)} needs you right now.</p>`;
  for (const q of shown.questions) drawFiles(q);
  drawSend();
}

function drawFiles(q) {
  const box = document.querySelector(`[data-id="${q.id}"] .files`);
  if (!q.images.length || !box) return;
  box.innerHTML = picturesHTML(withFiles(q));
  fitFrames(box);
  q.images.forEach((image, i) => {
    const got = files.get(image.src);
    const media = box.querySelector(`[data-zoom="${i}"]`)?.parentElement;
    if (got && !got.error) return;
    if (media) media.innerHTML = `<span class="waiting">${esc(got?.error || 'Loading…')}</span>`;
  });
  const missing = [...new Set(q.images.map(i => i.src))].filter(src => !files.has(src));
  if (!missing.length || box.dataset.loading) return;
  box.dataset.loading = '1';
  // One at a time per question keeps large photos from flooding the chat app.
  (async () => {
    for (const src of missing) {
      try { files.set(src, await tool('read_file', {hash:src.split('/').pop()})); }
      catch (error) { files.set(src, {error:/session|stopped/i.test(error.message) ? 'Ask the agent to show this again' : error.message}); }
      const box = document.querySelector(`[data-id="${q.id}"] .files`);
      if (box) { box.dataset.loading = '1'; drawFiles(q); }
    }
  })();
}

function drawSend() {
  const n = shown.questions.filter(ready).length;
  $('#sendrow').hidden = !n;
  $('#sendrow span').textContent = 'Nothing is saved until you send.';
  $('#send').textContent = busy ? 'Sending…' : `Send ${n} answer${n === 1 ? '' : 's'}`;
  $('#send').disabled = busy;
}
function redraw(q) { document.querySelector(`[data-id="${q.id}"] .controls`).innerHTML = controlsHTML(q); drawSend(); }

const answerText = (q, p) => p.type === 'option' ? `${p.option}) ${q.options[p.option.charCodeAt(0) - 97]}${p.note?.trim() ? `\nNote: ${p.note.trim()}` : ''}` : p.type === 'clarify' ? `Question for you first: ${p.note.trim()}` : p.note.trim();

async function send() {
  const list = shown.questions.filter(ready);
  if (!list.length || busy) return;
  busy = true; say(''); drawSend();
  try {
    const answers = list.map(q => { const p = picks.get(q.id); return {question:q.question, answer:answerText(q, p), id:q.id, revision:q.revision, type:p.type, ...(p.type === 'option' ? {option:p.option} : {}), note:p.note?.trim() || ''}; });
    const result = await tool('send_answers', {project:shown.project, answers});
    for (const id of result.saved) { picks.delete(id); outcome.delete(id); }
    for (const {id, why} of result.refused) outcome.set(id, why);
    shown = {...shown, sent:(shown.sent || 0) + result.saved.length, questions:shown.questions.filter(q => !result.saved.includes(q.id))};
    say(`Sent ${result.saved.length}.${result.refused.length ? ' Some were not saved. See the reason on each.' : ''}`);
    try { const fresh = await tool('read_questions', {...scope, project:shown.project}); shown = {...fresh, sent:shown.sent}; } catch {}
    draw();
  } catch (error) {
    if (/declin|denied|reject/i.test(error.message)) say('Not sent. Your answers are still here.');
    else await sendAsMessage(list, error);
  }
  busy = false;
  drawSend();
}

// The chat's session may have gone to sleep, which cuts this page off from the pool. A message still gets through and wakes it.
async function sendAsMessage(list, error) {
  const words = `My answers to the QIOR questions for ${shown.project}. The page could not save them, so record each one by closing its question with my answer in the note.\n\n${list.map(q => `${q.key}: ${q.question}\n${answerText(q, picks.get(q.id))}`).join('\n\n')}`;
  try {
    await request('ui/message', {role:'user', content:[{type:'text', text:words}]});
    for (const q of list) picks.delete(q.id);
    shown = {...shown, sent:(shown.sent || 0) + list.length, questions:shown.questions.filter(q => !list.includes(q))};
    draw();
    say('Sent as a message in this chat.');
  } catch { say(`Not sent: ${error.message} Your answers are still here.`); }
}

document.addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (link) { event.preventDefault(); return void request('ui/open-link', {url:link.href}).catch(() => {}); }
  const button = event.target.closest('button');
  if (!button) return;
  if (button.id === 'send') return void send();
  const card = button.closest('[data-id]'), q = card && shown.questions.find(item => item.id === Number(card.dataset.id));
  if (!q) return;
  if (button.dataset.zoom !== undefined) {
    // This page can be far taller than the screen, so the viewer opens where the user is looking.
    const top = Math.max(0, Math.min(button.getBoundingClientRect().top - 60, innerHeight - 640));
    $('#viewer').style.setProperty('--viewer-top', `${top}px`);
    return openViewer(withFiles(q), Number(button.dataset.zoom), {el:button, id:q.id, index:button.dataset.zoom}, pickOf(q).option ?? '', letter => choose(q, letter, true));
  }
  if (button.dataset.act === 'option') choose(q, button.dataset.value);
  if (button.dataset.act === 'mode') {
    const type = button.dataset.value;
    if (pickOf(q).type === type) picks.set(q.id, {}); else picks.set(q.id, {type, note:pickOf(q).note || ''});
    redraw(q);
    document.getElementById(`note-${q.id}`)?.focus();
  }
});
function choose(q, option, keep) {
  const now = pickOf(q);
  picks.set(q.id, now.type === 'option' && now.option === option && !keep ? {} : {type:'option', option, note:now.type === 'option' ? now.note : ''});
  redraw(q);
}
document.addEventListener('input', event => {
  if (!event.target.matches('.note')) return;
  const q = shown.questions.find(item => item.id === Number(event.target.closest('[data-id]').dataset.id));
  picks.set(q.id, {...pickOf(q), saved:false, note:event.target.value});
  drawSend();
});

let height = 0;
new ResizeObserver(() => {
  const next = Math.ceil(document.querySelector('main').getBoundingClientRect().height) + 6;
  if (next !== height) post({method:'ui/notifications/size-changed', params:{height:height = next}});
}).observe(document.querySelector('main'));
request('ui/initialize', {protocolVersion:'2026-01-26', appInfo:{name:'qior', version:'0.1.0'}, appCapabilities:{availableDisplayModes:['inline', 'fullscreen']}})
  .then(result => { paint(result.hostContext); post({method:'ui/notifications/initialized', params:{}}); });
