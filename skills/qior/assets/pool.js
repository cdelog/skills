const store = {
  get(key) { try { return JSON.parse(localStorage.getItem('qior.' + key)); } catch { return null; } },
  set(key, value) { try { value == null ? localStorage.removeItem('qior.' + key) : localStorage.setItem('qior.' + key, JSON.stringify(value)); } catch {} }
};
let data = null, history = [], tab = 'questions', project = store.get('project');
const opened = new Set(), timers = new Map();

// A draft is what is typed but not saved: {mode, text, revision}. It survives closing the tab.
const draft = id => store.get(`draft.${id}`);
const setDraft = (id, value) => store.set(`draft.${id}`, value);

const say = text => { $('#status').textContent = text; clearTimeout(say.timer); say.timer = setTimeout(() => { $('#status').textContent = ''; }, 6000); };
function ago(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 36) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}
const letterOf = i => String.fromCharCode(97 + i);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function api(path, body, options = {}) {
  const response = await fetch(path, body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body), ...options} : {});
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}

let latest = 0;
async function load() {
  const ticket = ++latest;
  try {
    const next = await api('/api/state');
    const past = tab === 'history' ? await api('/api/history') : history;
    if (ticket !== latest) return;
    data = next; history = past;
    $('#offline').hidden = true;
    render();
  } catch (error) { if (ticket === latest) $('#offline').hidden = false; }
}

const yours = item => item.kind !== 'task' && (item.state === 'open' || (item.state === 'answered' && !item.sent && item.answer.type !== 'done'));
const waiting = item => item.kind !== 'task' && item.state === 'open';
const todos = () => data.items.filter(i => i.state === 'todo' || (i.state === 'answered' && !i.sent && i.answer.type === 'done'));

function answerText(answer, options) {
  if (!answer) return '';
  if (answer.type === 'done') return `Done.${answer.note ? ` ${answer.note}` : ''}`;
  if (answer.type === 'clarify') return `You asked: ${answer.questionForAgent}`;
  return answer.decision + (answer.note ? `\nNote: ${answer.note}` : '');
}

function threadHTML(item) {
  const lines = item.thread.map(e => {
    if (e.type === 'reply') return ['The agent replied', e.text, e.at];
    if (e.type === 'answered') return e.answer.type === 'clarify' ? ['You asked', e.answer.questionForAgent, e.at, 'you'] : ['You answered', answerText(e.answer), e.at, 'you'];
    if (e.type === 'todo') return ['You, making it a to-do', e.note, e.at, 'you'];
    if (e.type === 'reopened') return ['You', 'Reopened this.', e.at, 'you'];
    if (e.type === 'changed') return ['Before it was reworded', e.before.question ? `${e.before.question}\n${e.before.options.map((o, i) => `(${letterOf(i)}) ${o}`).join('\n')}` : e.before.task, e.at];
  }).filter(Boolean);
  return lines.length ? `<ol class="thread" aria-label="Earlier on this question">${lines.map(([who, text, at, cls = '']) => `<li class="${cls}"><b>${who}, ${ago(at)}</b><span class="said">${linkedText(text)}</span></li>`).join('')}</ol>` : '';
}

const metaHTML = item => `<div class="meta">${item.blocking ? '<strong>Blocking work</strong>' : ''}<span>Asked ${ago(item.createdAt)}</span>${item.revision > 1 ? `<span>Reworded ${ago(item.thread.findLast(e => e.type === 'changed')?.at ?? item.changedAt)}</span>` : ''}</div>`;

const MODES = {
  custom:['Your answer', 'Write the answer you want the agent to use', 'Save answer'],
  clarify:['What do you need to know first?', 'The agent replies here, on this question', 'Save question'],
  todo:['What do you need to do? (optional)', 'For example: ask the landlord first', 'Move to my to-do list']
};

function cardHTML(item) {
  const saved = item.state === 'answered' ? item.answer : null;
  const d = draft(item.id);
  const mode = d?.mode || (saved && saved.type !== 'option' ? saved.type : '');
  const picked = !mode && saved?.type === 'option' ? saved.option : '';
  const [label, placeholder, save] = MODES[mode] || ['Optional note', 'Add context if it will change what the agent does'];
  return `<article class="question" tabindex="-1" data-id="${item.id}">${metaHTML(item)}
    <h2>${esc(item.question)}</h2><p class="implications">${linkedText(item.implications)}</p>${threadHTML(item)}
    ${item.images.length ? picturesHTML(item) : ''}
    <div class="options">${item.options.map((option, i) => `<button class="option" data-act="option" data-value="${letterOf(i)}" aria-pressed="${picked === letterOf(i)}"><span class="letter">${letterOf(i)}</span><span>${linkedText(option)}${i === 0 && item.recommended ? '<span class="recommend-tag">Recommended</span>' : ''}${i === 1 && item.considerB ? `<span class="consider-b">Consider (b) because ${esc(item.considerB)}</span>` : ''}</span></button>`).join('')}</div>
    ${picked ? '' : `<div class="actions">${[['custom', 'Custom answer'], ['clarify', 'Ask first'], ['todo', 'Make it a to-do'], ['later', 'Decide later']].map(([type, text]) => `<button class="special" data-act="${type === 'later' ? 'later' : 'mode'}" data-value="${type}" ${type === 'later' ? '' : `aria-pressed="${mode === type}"`}>${text}</button>`).join('')}</div>`}
    ${picked || mode ? `<label class="note-label" for="note-${item.id}">${label}</label><textarea class="note" id="note-${item.id}" placeholder="${placeholder}"></textarea>
    <div class="saveline">${mode ? `<button class="primary" data-act="save">${save}</button><button class="quiet" data-act="cancel">Cancel</button>` : ''}${saved && !d ? '<span class="saved">Saved</span>' : ''}</div>` : ''}
  </article>`;
}

const group = (key, title, rows) => rows.length ? [[key, `<details class="group" data-group="${key}" ${opened.has(key) ? 'open' : ''}><summary>${title} (${rows.length})</summary>${rows.join('')}</details>`]] : [];

function projectNames() {
  return [...new Set([...data.sources.map(s => s.project), ...data.items.map(i => i.project)])].sort((a, b) => a.localeCompare(b));
}

function headBlock() {
  const sources = data.sources.filter(s => s.project === project);
  const lines = sources.map(s => {
    const who = sources.length > 1 || s.source !== 'main' ? `${esc(s.source)}: ` : '';
    if (s.wakeError) return `<p class="warn" title="${esc(s.wakeError)}">${who}couldn’t be woken. Your answers are safe here, and it gets them when it next checks.</p>`;
    if (s.refreshAt) return `<p>${who}asked to recheck its list ${ago(s.refreshAt)}</p>`;
    const old = !s.confirmedAt || Date.now() - s.confirmedAt > 864e5;
    return `<p class="${old ? 'warn' : ''}">${who}${s.confirmedAt ? `list confirmed ${ago(s.confirmedAt)}` : 'list never confirmed'}</p>`;
  }).join('');
  const failed = sources.some(s => s.wakeError);
  const button = data.canWake && sources.some(s => s.wakes) ? (failed ? '<button data-act="send">Try again</button>' : '<button data-act="refresh">Ask for an up-to-date list</button>') : '';
  return ['head', `<section class="head"><div><h1>${esc(project)}</h1>${lines}</div>${button}</section>`];
}

function questionBlocks() {
  const names = projectNames();
  if (!names.length) return [['empty', '<div class="empty"><h2>No questions yet</h2><p>Your agents’ questions show up here as they ask them.</p></div>']];
  const items = data.items.filter(i => i.project === project);
  const cards = items.filter(yours);
  const topics = Map.groupBy(cards, i => i.topic);
  const ordered = [...topics].sort(([, a], [, b]) => b.some(i => i.blocking) - a.some(i => i.blocking));
  const blocks = [headBlock()];
  for (const [topic, list] of ordered) {
    blocks.push([`topic:${topic}`, `<h2 class="topic">${esc(topic)}</h2>`]);
    for (const item of list.sort((a, b) => b.blocking - a.blocking || a.id - b.id)) blocks.push([`card:${item.id}`, cardHTML(item)]);
  }
  if (!cards.some(waiting)) {
    const next = names.map(name => [name, data.items.filter(i => i.project === name && waiting(i)).length]).find(([name, n]) => n && name !== project);
    blocks.push(['clear', `<div class="empty"><h2>${cards.length ? 'That’s all of them' : 'Nothing needs you here'}</h2>${next ? `<button class="primary" data-act="project" data-value="${esc(next[0])}">Next: ${esc(next[0])} (${next[1]})</button>` : '<p>No project has an open question for you.</p>'}</div>`]);
  }
  blocks.push(...group('later', 'Decide later', items.filter(i => i.state === 'later').map(i => `<div class="row" data-id="${i.id}"><p class="q">${esc(i.question)}</p><div class="actions"><button data-act="reopen">Bring back</button></div></div>`)));
  blocks.push(...group('sent', 'With the agent', items.filter(i => i.state === 'answered' && i.sent).map(i => `<div class="row" data-id="${i.id}"><p class="q">${esc(i.question || i.task)}</p><p class="said">${linkedText(answerText(i.answer))}</p><div class="meta">${i.read ? 'The agent has read this' : 'Not read yet'}</div><div class="actions"><button data-act="reopen">Change answer</button></div></div>`)));
  if (cards.length) blocks.push(['keys', '<p class="keys">Keys: J and K move between questions. Letters choose an answer.</p>']);
  return blocks;
}

function todoBlocks() {
  const list = todos();
  if (!list.length) return [['empty', '<div class="empty"><h2>Nothing on your list</h2><p>Use “Make it a to-do” on a question you can’t answer from here.</p></div>']];
  const blocks = [];
  for (const [name, items] of [...Map.groupBy(list, i => i.project)].sort(([a], [b]) => a.localeCompare(b))) {
    blocks.push([`todo:${name}`, `<h2 class="topic">${esc(name)}</h2>`]);
    for (const item of items.sort((a, b) => b.blocking - a.blocking || a.id - b.id)) {
      const done = item.state === 'answered';
      blocks.push([`card:${item.id}`, `<article class="question" tabindex="-1" data-id="${item.id}">${metaHTML(item)}<h2>${esc(item.task || item.question)}</h2>
        ${item.detail || item.implications ? `<p class="implications">${linkedText(item.detail || item.implications)}</p>` : ''}${threadHTML(item)}
        ${done ? `<p class="saved">${esc(answerText(item.answer))}</p><div class="actions"><button data-act="reopen">Not done yet</button></div>`
          : `<label class="note-label" for="note-${item.id}">${item.task ? 'Anything the agent should know (optional)' : 'What did you find out or decide?'}</label><textarea class="note" id="note-${item.id}"></textarea><div class="saveline"><button class="primary" data-act="done">Done</button>${item.task ? '' : '<button class="quiet" data-act="reopen">Answer it as a question</button>'}</div>`}</article>`]);
    }
  }
  return blocks;
}

function historyBlocks() {
  const rows = history.filter(i => i.project === project);
  return [['hhead', `<section class="head"><h1>${esc(project)}</h1></section>`], ...(rows.length ? rows.map(i => [`h:${i.id}`, `<details class="row" data-group="h${i.id}" data-id="${i.id}" ${opened.has(`h${i.id}`) ? 'open' : ''}><summary><span class="q">${esc(i.text)}</span></summary>
    <p class="outcome"><b>${i.answer ? 'Settled' : 'Withdrawn by the agent'}, ${ago(i.closedAt)}:</b> ${linkedText(i.outcome)}</p>${threadHTML(i)}
    <div class="actions"><button data-act="reopen">Reopen</button></div></details>`]) : [['empty', '<div class="empty"><h2>No history yet</h2></div>']])];
}

function render() {
  if (!data) return;
  const names = projectNames();
  if (!names.includes(project)) project = names.find(name => data.items.some(i => i.project === name && waiting(i))) || names[0] || null;
  const open = data.items.filter(waiting).length, pending = todos().filter(i => i.state === 'todo').length;
  document.title = open ? `(${open}) QIOR · Pool` : 'QIOR · Pool';
  for (const button of document.querySelectorAll('[data-tab]')) {
    if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    const count = {questions:open, todo:pending}[button.dataset.tab];
    if (button.querySelector('b')) button.querySelector('b').textContent = count || '';
  }
  $('#projects').hidden = tab === 'todo' || !names.length;
  const nav = names.map(name => {
    const n = data.items.filter(i => i.project === name && waiting(i)).length;
    return `<button data-act="project" data-value="${esc(name)}" aria-current="${name === project}" class="${n ? '' : 'none'}">${esc(name)}${tab === 'history' ? '' : `<b>${n}</b>`}</button>`;
  }).join('');
  if ($('#projects').dataset.html !== nav) { $('#projects').innerHTML = nav; $('#projects').dataset.html = nav; }
  patch({questions:questionBlocks, todo:todoBlocks, history:historyBlocks}[tab]());

  const unsent = data.items.filter(i => i.state === 'answered' && !i.sent && (tab === 'todo' || i.project === project));
  $('#sendbar').hidden = !unsent.length || tab === 'history';
  $('#sendbar span').textContent = `${plural(unsent.length, 'answer')} saved. Sends itself after ${Math.max(1, Math.round(data.quietMs / 60000))} quiet min.`;
}

// Replace only blocks that changed, so typing, focus and scroll stay put while agents edit the list.
function patch(blocks) {
  const main = $('#view');
  const old = new Map([...main.children].map(node => [node.dataset.block, node]));
  const active = document.activeElement, focus = active?.id && {id:active.id, start:active.selectionStart, end:active.selectionEnd};
  let cursor = main.firstElementChild;
  const fitLater = [];
  for (const [key, html] of blocks) {
    let node = old.get(key);
    old.delete(key);
    if (!node || node.source !== html) {
      const holder = document.createElement('template');
      holder.innerHTML = html;
      const fresh = holder.content.firstElementChild;
      fresh.dataset.block = key;
      fresh.source = html;
      const note = fresh.querySelector('.note');
      if (note) {
        const item = data.items.find(i => i.id === Number(fresh.dataset.id));
        const saved = item.state === 'answered' ? item.answer : null;
        note.value = draft(item.id)?.text ?? (saved?.type === 'option' ? saved.note : saved?.type === 'custom' ? saved.decision : saved?.questionForAgent) ?? '';
      }
      if (node && keepPictures(node, fresh)) node.source = html;
      else {
        if (node) { if (cursor === node) cursor = fresh; node.replaceWith(fresh); }
        node = fresh;
        fitLater.push(fresh);
      }
    }
    if (node === cursor) cursor = cursor.nextElementSibling;
    else main.insertBefore(node, cursor);
  }
  for (const node of old.values()) node.remove();
  fitLater.forEach(fitFrames);
  if (focus && document.activeElement?.id !== focus.id) {
    const target = document.getElementById(focus.id);
    if (target) { target.focus({preventScroll:true}); target.setSelectionRange?.(focus.start, focus.end); }
  }
}

// Compared pages would reload and lose their place, so an unchanged comparison stays where it is.
function keepPictures(node, fresh) {
  const before = node.querySelector(':scope > .pictures'), after = fresh.querySelector(':scope > .pictures');
  const files = pictures => [...pictures.querySelectorAll('img, iframe')].map(el => el.getAttribute('src') + el.alt + el.title).join();
  if (!before || !after || files(before) !== files(after)) return false;
  for (const child of [...node.childNodes]) if (child !== before) child.remove();
  const children = [...fresh.childNodes], at = children.indexOf(after);
  before.before(...children.slice(0, at));
  before.after(...children.slice(at + 1));
  return true;
}

async function respond(item, type, extra = {}, options) {
  await api('/api/respond', {id:item.id, revision:item.revision, type, ...extra}, options);
}

// Notes on a chosen option save themselves. Written answers wait for the Save button.
function saveNote(id, options) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const item = data.items.find(i => i.id === id), d = draft(id);
  if (!item || !d || d.mode || item.state !== 'answered' || item.sent || item.answer.type !== 'option') return;
  return respond(item, 'option', {value:item.answer.option, note:d.text}, options).then(() => { if (draft(id)?.text === d.text) setDraft(id, null); });
}

const act = {
  async option(item, button) {
    const chosen = button.dataset.value, current = item.state === 'answered' && item.answer.type === 'option' ? item.answer : null;
    const note = draft(item.id)?.mode ? '' : draft(item.id)?.text ?? current?.note ?? '';
    if (current?.option === chosen && !draft(item.id)?.mode) await respond(item, 'reopen');
    else await respond(item, 'option', {value:chosen, note});
    setDraft(item.id, null);
  },
  async mode(item, button) {
    const mode = button.dataset.value, d = draft(item.id);
    if (d?.mode === mode) return void setDraft(item.id, null);
    const saved = item.state === 'answered' && item.answer.type === mode ? item.answer.decision || item.answer.questionForAgent : '';
    setDraft(item.id, {mode, text:d?.text || saved});
    render();
    document.getElementById(`note-${item.id}`)?.focus();
  },
  async save(item) {
    const mode = draft(item.id)?.mode || item.answer?.type, note = document.getElementById(`note-${item.id}`).value;
    await respond(item, mode, {note});
    setDraft(item.id, null);
    if (mode === 'todo') say('Moved to your to-do list.');
  },
  async cancel(item) {
    if (!draft(item.id) && item.state === 'answered') await respond(item, 'reopen');
    setDraft(item.id, null);
  },
  async later(item) { await respond(item, 'later'); setDraft(item.id, null); say('Set aside under “Decide later”.'); },
  async done(item) { await respond(item, 'done', {note:document.getElementById(`note-${item.id}`).value}); setDraft(item.id, null); },
  async reopen(item) { await respond(item, 'reopen'); setDraft(item.id, null); if (item.state !== 'later') say('It’s back in your list.'); }
};

document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.tab) { tab = button.dataset.tab; render(); scrollTo(0, 0); return load(); }
  if (button.dataset.zoom !== undefined) {
    const card = button.closest('[data-id]'), item = data.items.find(i => i.id === Number(card.dataset.id));
    return openViewer(item, Number(button.dataset.zoom), {el:button, id:card.dataset.id, index:button.dataset.zoom}, item.answer?.type === 'option' && !draft(item.id)?.mode ? item.answer.option : '',
      tab === 'questions' ? letter => card.querySelector(`[data-act="option"][data-value="${letter}"]`)?.click() : null);
  }
  const {act:name, value} = button.dataset;
  if (!name) return;
  if (name === 'project') { project = value; store.set('project', project); render(); return scrollTo(0, 0); }
  const id = Number(button.closest('[data-id]')?.dataset.id);
  const item = data.items.find(i => i.id === id) || history.find(i => i.id === id);
  button.disabled = true;
  try {
    if (name === 'send') {
      await Promise.all([...timers.keys()].map(key => saveNote(key)));
      const projects = tab === 'todo' ? [...new Set(todos().filter(i => i.state === 'answered').map(i => i.project))] : [project];
      for (const p of projects) await api('/api/send', {project:p});
      say('Sent.');
    } else if (name === 'refresh') { await api('/api/refresh', {project}); say('Asked. New and dropped questions show up here on their own.'); }
    else if (item) await act[name](item, button);
  } catch (error) { say(error.message); }
  button.disabled = false;
  await load();
});

document.addEventListener('input', event => {
  if (!event.target.matches('.note')) return;
  const id = Number(event.target.closest('[data-id]').dataset.id), item = data.items.find(i => i.id === id);
  const mode = draft(id)?.mode || (item.state === 'answered' && item.answer.type !== 'option' ? item.answer.type : undefined);
  setDraft(id, {mode, text:event.target.value});
  const saved = event.target.closest('.question').querySelector('.saveline .saved');
  if (saved) { saved.textContent = 'Saving…'; event.target.closest('.question').source = ''; }
  if (mode || item.state !== 'answered') return;
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => Promise.resolve(saveNote(id)).then(load, error => say(error.message)), 700));
});
addEventListener('pagehide', () => { for (const id of timers.keys()) saveNote(id, {keepalive:true})?.catch(() => {}); });
document.addEventListener('toggle', event => {
  const key = event.target.dataset?.group;
  if (key) event.target.open ? opened.add(key) : opened.delete(key);
}, true);

document.addEventListener('keydown', event => {
  if (tab !== 'questions' || event.ctrlKey || event.metaKey || event.altKey || event.target.matches('textarea') || $('#viewer').open) return;
  const cards = [...document.querySelectorAll('#view .question')], at = cards.indexOf(document.activeElement?.closest('.question'));
  const key = event.key.toLowerCase();
  if (key === 'j' || key === 'k') {
    const next = cards[Math.max(0, Math.min(cards.length - 1, at < 0 ? 0 : at + (key === 'j' ? 1 : -1)))];
    next?.focus({preventScroll:true});
    next?.scrollIntoView({block:'start'});
  } else if (at >= 0 && /^[a-i]$/.test(key)) cards[at].querySelector(`[data-act="option"][data-value="${key}"]`)?.click();
});

load();
setInterval(() => { if (!document.hidden) load(); }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
