const store = {
  get(key) { try { return JSON.parse(localStorage.getItem('qior.' + key)); } catch { return null; } },
  set(key, value) { try { value == null ? localStorage.removeItem('qior.' + key) : localStorage.setItem('qior.' + key, JSON.stringify(value)); } catch {} }
};
let data = null, history = [], tab = 'questions', project = store.get('project');
const opened = new Set(), answered = [];

// A draft is what is typed but not saved: {mode, text}, plus {option, revision} for a note on an option.
// It survives closing the tab.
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

async function api(path, body) {
  const response = await fetch(path, body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {});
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

const unsent = item => item.kind !== 'task' && item.state === 'answered' && !item.sent && item.answer.type !== 'done';
const waiting = item => item.kind !== 'task' && item.state === 'open';
const todos = () => data.items.filter(i => i.state === 'todo' || (i.state === 'answered' && !i.sent && i.answer.type === 'done'));

const decided = item => item.edit && item.answer.type === 'option' ? (item.answer.option === 'a' ? `Approved: ${item.edit.new || 'remove it'}` : `Kept: ${item.edit.old || 'nothing'}`) : answerText(item.answer);
function answerText(answer) {
  if (!answer) return '';
  if (answer.type === 'done') return `Done.${answer.note ? ` ${answer.note}` : ''}`;
  if (answer.type === 'clarify') return `You asked: ${answer.questionForAgent}`;
  return answer.decision + (answer.note ? `\nNote: ${answer.note}` : '');
}

const wording = ({question, task, options = [], edit}) => edit ? `Old: ${edit.old || '(nothing)'}\nNew: ${edit.new || '(nothing)'}` : question ? `${question}\n${options.map((o, i) => `(${letterOf(i)}) ${o}`).join('\n')}` : task;

function threadHTML(item) {
  const lines = item.thread.map(e => {
    if (e.type === 'reply') return ['The agent replied', e.text, e.at];
    if (e.type === 'answered') return e.answer.type === 'clarify' ? ['You asked', e.answer.questionForAgent, e.at, 'you'] : ['You answered', answerText(e.answer), e.at, 'you'];
    if (e.type === 'todo') return ['You, making it a to-do', e.note, e.at, 'you'];
    if (e.type === 'started') return ['You', `Let’s do it.${e.note ? ` ${e.note}` : ''}`, e.at, 'you'];
    if (e.type === 'reopened') return ['You', 'Reopened this.', e.at, 'you'];
    // New pictures alone also count as a change, and repeating the same words would only add to the reading.
    if (e.type === 'changed' && wording(e.before) !== wording(item)) return ['Before it was reworded', wording(e.before), e.at];
  }).filter(Boolean);
  return lines.length ? `<ol class="thread" aria-label="Earlier on this question">${lines.map(([who, text, at, cls = '']) => `<li class="${cls}"><b>${who}, ${ago(at)}</b><span class="said">${linkedText(text)}</span></li>`).join('')}</ol>` : '';
}

const metaHTML = item => `<div class="meta">${item.blocking ? '<strong>Blocking work</strong>' : ''}<span>Asked ${ago(item.createdAt)}</span>${item.revision > 1 ? `<span>Reworded ${ago(item.thread.findLast(e => e.type === 'changed')?.at ?? item.changedAt)}</span>` : ''}</div>`;

const MODES = {
  custom:['Your answer', 'Write the answer you want the agent to use', 'Save answer'],
  clarify:['What do you need to know first?', 'The agent replies here, on this question', 'Save question'],
  todo:['What do you need to do? (optional)', 'For example: ask the landlord first', 'Move to my to-do list']
};

// One piece of text to approve: small enough that a long list goes quickly.
function editHTML(item) {
  const mode = draft(item.id)?.mode || '';
  const [label, , save] = MODES[mode] || [];
  return `<article class="question edit" tabindex="-1" data-id="${item.id}"><h3>${esc(item.question)}</h3>${item.implications ? `<p class="implications">${linkedText(item.implications)}</p>` : ''}${threadHTML(item)}
    <div class="old"><span class="visually-hidden">Old: </span>${item.edit.old ? `<del>${esc(item.edit.old)}</del>` : '<i>Nothing today</i>'}</div>
    <div class="new"><span class="visually-hidden">New: </span>${item.edit.new ? esc(item.edit.new) : '<i>Remove it</i>'}</div>
    ${mode ? `<label class="note-label" for="note-${item.id}">${mode === 'custom' ? 'The text to use' : label}</label><textarea class="note" id="note-${item.id}"></textarea><div class="saveline"><button class="primary" data-act="save">${mode === 'custom' ? 'Use this' : save}</button><button class="quiet" data-act="cancel">Cancel</button></div>`
      : '<div class="actions"><button class="approve" data-act="option" data-value="a">Approve</button><button data-act="option" data-value="b">Keep old</button><button data-act="mode" data-value="custom">Edit</button><button data-act="mode" data-value="clarify">Ask</button></div>'}</article>`;
}

const PENCIL = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/><path d="M14 7l3 3"/></svg>';

// Tapping an option answers at once. Its pencil opens a note under it, and nothing is saved until the note is.
function optionHTML(item, option, i) {
  const letter = letterOf(i), d = draft(item.id), noting = d?.mode === 'option' && d.option === letter;
  return `<div class="choice"><button class="option" data-act="option" data-value="${letter}" ${noting ? 'aria-pressed="true"' : ''}><span class="letter">${letter}</span><span>${linkedText(option)}${i === 0 && item.recommended ? '<span class="recommend-tag">Recommended</span>' : ''}${i === 1 && item.considerB ? `<span class="consider-b">Consider (b) because ${esc(item.considerB)}</span>` : ''}</span></button><button class="pencil" data-act="note" data-value="${letter}" aria-expanded="${noting}" aria-label="Choose ${letter} and add a note" title="Choose ${letter} and add a note">${PENCIL}</button></div>
    ${noting ? `<div class="noting"><label class="note-label" for="note-${item.id}">Your note with (${letter})</label><textarea class="note" id="note-${item.id}"></textarea><div class="saveline"><button class="primary" data-act="save">Answer (${letter})</button><button class="quiet" data-act="cancel">Cancel</button></div></div>` : ''}`;
}

function cardHTML(item) {
  if (item.edit) return editHTML(item);
  const mode = draft(item.id)?.mode || '';
  const [label, placeholder, save] = MODES[mode] || [];
  return `<article class="question" tabindex="-1" data-id="${item.id}">${metaHTML(item)}
    <h2>${esc(item.question)}</h2><p class="implications">${linkedText(item.implications)}</p>${threadHTML(item)}
    ${item.images.length ? picturesHTML(item) : ''}
    <div class="options">${item.options.map((option, i) => optionHTML(item, option, i)).join('')}</div>
    <div class="actions">${[['custom', 'Custom answer'], ['clarify', 'Ask first'], ['todo', 'Make it a to-do'], ['later', 'Decide later']].map(([type, text]) => `<button class="special" data-act="${type === 'later' ? 'later' : 'mode'}" data-value="${type}" ${type === 'later' ? '' : `aria-pressed="${mode === type}"`}>${text}</button>`).join('')}</div>
    ${label ? `<label class="note-label" for="note-${item.id}">${label}</label><textarea class="note" rows="1" id="note-${item.id}" placeholder="${placeholder}"></textarea>
    <div class="saveline"><button class="primary" data-act="save">${save}</button><button class="quiet" data-act="cancel">Cancel</button></div>` : ''}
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
  const cards = items.filter(waiting);
  const topics = Map.groupBy(cards, i => i.topic);
  const ordered = [...topics].sort(([, a], [, b]) => b.some(i => i.blocking) - a.some(i => i.blocking));
  const blocks = [headBlock()];
  for (const [topic, list] of ordered) {
    const edits = list.filter(i => i.edit && !draft(i.id));
    blocks.push([`topic:${topic}`, `<div class="topic"><h2>${esc(topic)}</h2><span>${list.length} left</span>${edits.length > 1 ? `<button class="quiet" data-act="approveall" data-value="${esc(topic)}">Approve all ${edits.length} texts</button>` : ''}</div>`]);
    for (const item of list.sort((a, b) => b.blocking - a.blocking || a.id - b.id)) blocks.push([`card:${item.id}`, cardHTML(item)]);
  }
  const ready = items.filter(unsent);
  if (!cards.length) {
    const next = names.map(name => [name, data.items.filter(i => i.project === name && waiting(i)).length]).find(([name, n]) => n && name !== project);
    blocks.push(['clear', `<div class="empty"><h2>${ready.length ? 'That’s all of them' : 'Nothing needs you here'}</h2>${next ? `<button class="primary" data-act="project" data-value="${esc(next[0])}">Next: ${esc(next[0])} (${next[1]})</button>` : '<p>No project has an open question for you.</p>'}</div>`]);
  }
  blocks.push(...group('ready', 'Answered, not sent yet', ready.map(i => `<div class="row slim" data-id="${i.id}"><div><p class="q">${esc(i.question)}</p><p class="said">${linkedText(decided(i))}</p></div><div class="actions"><button data-act="change">Change</button></div></div>`)));
  blocks.push(...group('later', 'Decide later', items.filter(i => i.state === 'later').map(i => `<div class="row" data-id="${i.id}"><p class="q">${esc(i.question)}</p><div class="actions"><button data-act="reopen">Bring back</button></div></div>`)));
  blocks.push(...group('sent', 'With the agent', items.filter(i => i.state === 'answered' && i.sent).map(i => `<div class="row" data-id="${i.id}"><p class="q">${esc(i.question || i.task)}</p><p class="said">${linkedText(decided(i))}</p><div class="meta">${i.read ? 'The agent has read this' : 'Not read yet'}</div><div class="actions"><button data-act="reopen">Change answer</button></div></div>`)));
  if (cards.length) blocks.push(['keys', '<p class="keys">Keys: J and K move between questions. Letters choose an answer.</p>']);
  return blocks;
}

const agentOf = item => { const s = data.sources.find(s => s.project === item.project && s.source === item.source); return {name:s?.agent || item.project, wakes:!!(data.canWake && s?.wakes)}; };

function todoActions(item) {
  const {name, wakes} = agentOf(item), started = item.thread.findLast(e => e.type === 'started');
  return `<label class="note-label" for="note-${item.id}">${item.task ? 'Anything the agent should know (optional)' : 'What did you find out or decide?'}</label><textarea class="note" rows="1" id="note-${item.id}"></textarea>
    ${started ? `<p class="told" role="status"><b>${esc(name)} is getting ready.</b> You told it ${ago(started.at)}. Carry on in its chat.</p>` : ''}
    <div class="actions">${wakes ? `<button class="${started ? '' : 'primary'}" data-act="start">${started ? 'Tell it again' : 'Let’s do it'}</button>` : ''}<button data-act="done">${item.task ? 'Already done' : 'Done'}</button>${item.task ? '' : '<button data-act="reopen">Answer it as a question</button>'}</div>
    ${wakes ? '' : `<p class="told">Open the ${esc(name)} chat to work on this.</p>`}`;
}

function todoBlocks() {
  const list = todos();
  if (!list.length) return [['empty', '<div class="empty"><h2>Nothing on your list</h2><p>Use “Make it a to-do” on a question you can’t answer from here.</p></div>']];
  const blocks = [];
  for (const [name, items] of [...Map.groupBy(list, i => i.project)].sort(([a], [b]) => a.localeCompare(b))) {
    blocks.push([`todo:${name}`, `<h2 class="topic">${esc(name)}</h2>`]);
    for (const item of items.sort((a, b) => b.blocking - a.blocking || a.id - b.id)) {
      const done = item.state === 'answered';
      blocks.push([`card:${item.id}`, `<article class="question" tabindex="-1" data-id="${item.id}"><div class="from"><b>${esc(agentOf(item).name)}</b> chat</div>${metaHTML(item)}<h2>${esc(item.task || item.question)}</h2>
        ${item.detail || item.implications ? `<p class="implications">${linkedText(item.detail || item.implications)}</p>` : ''}${threadHTML(item)}
        ${done ? `<p class="saved">${esc(answerText(item.answer))}</p><div class="actions"><button data-act="reopen">Not done yet</button></div>`
          : todoActions(item)}</article>`]);
    }
  }
  return blocks;
}

function historyBlocks() {
  const rows = history.filter(i => i.project === project);
  return [['hhead', `<section class="head"><h1>${esc(project)}</h1></section>`], ...(rows.length ? rows.map(i => [`h:${i.id}`, `<details class="row" data-group="h${i.id}" data-id="${i.id}" ${opened.has(`h${i.id}`) ? 'open' : ''}><summary><span class="q">${esc(i.text)}</span></summary>
    <p class="outcome"><b>${i.thread.findLast(e => ['closed', 'withdrawn'].includes(e.type))?.type === 'closed' ? 'Settled' : 'Withdrawn by the agent'}, ${ago(i.closedAt)}:</b> ${linkedText(i.outcome)}</p>${threadHTML(i)}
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

  const saved = data.items.filter(i => i.state === 'answered' && !i.sent && (tab === 'todo' || i.project === project));
  $('#sendbar').hidden = !saved.length || tab === 'history';
  $('#undo').hidden = !lastAnswer();
  $('#sendbar span').textContent = `${plural(saved.length, 'answer')} saved. Sends itself after ${Math.max(1, Math.round(data.quietMs / 60000))} quiet min.`;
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
        note.value = draft(Number(fresh.dataset.id))?.text ?? '';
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

async function respond(item, type, extra = {}) {
  await api('/api/respond', {id:item.id, revision:item.revision, type, ...extra});
}

// The latest answer that can still be taken back from here.
const lastAnswer = () => answered.findLast(ids => ids.some(id => data.items.some(i => i.id === id && i.project === project && unsent(i))));

// Puts an answered question back in the list with what was written, so changing it never means retyping.
async function takeBack(item) {
  const {type, note, decision, questionForAgent} = item.answer;
  await respond(item, 'reopen');
  setDraft(item.id, type === 'option' ? (note ? {mode:'option', option:item.answer.option, revision:item.revision, text:note} : null) : {mode:type, text:decision ?? questionForAgent});
}

const act = {
  async option(item, button) {
    // With a note open, another option takes the note over instead of answering without it.
    if (draft(item.id)?.mode === 'option') return act.note(item, button);
    await respond(item, 'option', {value:button.dataset.value});
    setDraft(item.id, null);
    answered.push([item.id]);
  },
  async note(item, button) {
    const option = button.dataset.value, d = draft(item.id);
    if (button.dataset.act === 'note' && d?.mode === 'option' && d.option === option) return void setDraft(item.id, d.text ? {text:d.text} : null);
    setDraft(item.id, {mode:'option', option, revision:item.revision, text:d?.text || ''});
    render();
    document.getElementById(`note-${item.id}`)?.focus();
  },
  change:takeBack,
  async mode(item, button) {
    const mode = button.dataset.value, d = draft(item.id);
    if (d?.mode === mode) return void setDraft(item.id, d.text ? {text:d.text} : null);
    setDraft(item.id, {mode, text:d?.text || (item.edit && mode === 'custom' ? item.edit.new : '')});
    render();
    document.getElementById(`note-${item.id}`)?.focus();
  },
  async save(item) {
    const d = draft(item.id), {mode} = d, note = document.getElementById(`note-${item.id}`).value;
    // The letter may mean something else now, so look again before it counts.
    if (mode === 'option' && d.revision !== item.revision) {
      setDraft(item.id, {...d, revision:item.revision});
      throw Error('This was reworded while you were writing. Check it, then answer again.');
    }
    await respond(item, mode, {note, value:d.option});
    setDraft(item.id, null);
    if (mode === 'todo') say('Moved to your to-do list.'); else answered.push([item.id]);
  },
  async cancel(item) { setDraft(item.id, null); },
  async later(item) { await respond(item, 'later'); setDraft(item.id, null); say('Set aside under “Decide later”.'); },
  async start(item, button) {
    const {name} = agentOf(item);
    button.textContent = `Telling ${name}…`;
    try { await api('/api/start', {id:item.id, note:document.getElementById(`note-${item.id}`).value}); }
    catch (error) { button.textContent = 'Let’s do it'; throw error; }
    setDraft(item.id, null);
    say(`${name} is getting ready. Go to its chat.`);
  },
  async done(item) { await respond(item, 'done', {note:document.getElementById(`note-${item.id}`).value}); setDraft(item.id, null); },
  async reopen(item) { await respond(item, 'reopen'); setDraft(item.id, null); if (item.state !== 'later') say('It’s back in your list.'); }
};

document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.tab) { tab = button.dataset.tab; render(); scrollTo(0, 0); return load(); }
  if (button.dataset.zoom !== undefined) {
    const card = button.closest('[data-id]'), item = data.items.find(i => i.id === Number(card.dataset.id));
    return openViewer(item, Number(button.dataset.zoom), {el:button, id:card.dataset.id, index:button.dataset.zoom}, '',
      tab === 'questions' ? letter => card.querySelector(`[data-act="option"][data-value="${letter}"]`)?.click() : null);
  }
  const {act:name, value} = button.dataset;
  if (!name) return;
  // The next card slides under the finger as one leaves, so a double tap must not answer it too.
  if (name === 'option' && event.detail && event.timeStamp - moved < 350) return;
  if (name === 'project') { project = value; store.set('project', project); render(); return scrollTo(0, 0); }
  const id = Number(button.closest('[data-id]')?.dataset.id);
  const item = data.items.find(i => i.id === id) || history.find(i => i.id === id);
  const cards = [...document.querySelectorAll('#view .question')], place = cards.indexOf(button.closest('.question'));
  button.disabled = true;
  try {
    if (name === 'undo') { const ids = lastAnswer(); answered.splice(answered.indexOf(ids), 1); for (const i of data.items.filter(i => ids.includes(i.id) && unsent(i))) await takeBack(i); }
    else if (name === 'approveall') {
      const list = data.items.filter(i => i.project === project && i.topic === value && i.edit && waiting(i) && !draft(i.id)), done = [];
      answered.push(done);
      for (const i of list) { await respond(i, 'option', {value:'a'}); done.push(i.id); }
    } else if (name === 'send') {
      const projects = tab === 'todo' ? [...new Set(todos().filter(i => i.state === 'answered').map(i => i.project))] : [project];
      for (const p of projects) await api('/api/send', {project:p});
      say('Sent.');
    } else if (name === 'refresh') { await api('/api/refresh', {project}); say('Asked. New and dropped questions show up here on their own.'); }
    else if (item) await act[name](item, button);
  } catch (error) { say(error.message); }
  button.disabled = false;
  await load();
  const gone = place >= 0 && !document.querySelector(`#view .question[data-id="${id}"]`);
  if (gone) moved = performance.now();
  // Keyboard users carry on from the card that took this one's place.
  if (event.detail === 0 && gone) {
    const left = document.querySelectorAll('#view .question');
    if (document.activeElement === document.body) left[Math.min(place, left.length - 1)]?.focus();
  }
});
let moved = -1000;

document.addEventListener('input', event => {
  if (!event.target.matches('.note')) return;
  const id = Number(event.target.closest('[data-id]').dataset.id), d = draft(id);
  setDraft(id, d?.mode || event.target.value ? {...d, text:event.target.value} : null);
});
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
  } else if (at >= 0 && /^[a-l]$/.test(key)) cards[at].querySelector(`[data-act="option"][data-value="${key}"]`)?.click();
});

load();
setInterval(() => { if (!document.hidden) load(); }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
