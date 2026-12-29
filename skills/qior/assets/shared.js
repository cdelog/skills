'use strict';
// Used by the sheet and the pool page: safe text, comparison grids, and the full screen viewer.
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function linkedText(value) {
  // Stop at escaped quotes and angle brackets, but keep query string ampersands.
  return esc(value).replace(/\bhttps:\/\/(?:&amp;|[^\s&])+/gi, match => {
    const url = match.replace(/(?<!&amp)[.,);]+$/, '');
    if (!URL.canParse(url)) return match;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>${match.slice(url.length)}`;
  });
}
const upper = letter => letter.toUpperCase();
const isPage = p => p.html !== undefined || p.page === true;

// Pages run in a sandbox with no origin, so they can't reach the sheet, the pool, or the network.
const mediaHTML = p => isPage(p)
  ? `<div class="page-frame" data-width="${p.width}"><iframe title="${esc(p.alt)}" sandbox="allow-scripts" loading="lazy" ${p.html !== undefined ? `srcdoc="${esc(p.html)}"` : `src="${esc(p.src)}"`}></iframe></div>`
  : `<img src="${esc(p.src)}" alt="${esc(p.alt)}" loading="lazy" decoding="async" draggable="false">`;

function picturesHTML(q) {
  const grid = comparisonGrid(q);
  return `<div class="pictures" data-cols="${grid.letters.length > 4 ? 'many' : grid.letters.length}">${grid.views.map(view => `${view ? `<h3 class="view-name">${esc(view)}</h3>` : ''}<div class="picture-row">${grid.letters.map(letter => {
    const p = grid.cell(letter, view);
    const label = `${upper(letter)}${view ? ` · ${esc(view)}` : ''}`;
    return p ? `<figure><div class="media">${mediaHTML(p)}<button class="image-button" data-zoom="${p.index}" aria-label="Open ${upper(letter)}${view ? `, ${esc(view)},` : ''} full screen"></button></div><figcaption><b>${label}</b> ${esc(view ? p.alt.replace(` (${view})`, '') : p.alt)}</figcaption></figure>`
      : `<figure class="missing"><span>Nothing to show</span><figcaption><b>${label}</b></figcaption></figure>`;
  }).join('')}</div>`).join('')}</div>`;
}

// A page is laid out at its own width, then scaled down to the space it gets.
function fitFrame(box) {
  const width = Number(box.dataset.width), space = box.clientWidth;
  if (!space) return;
  const inViewer = !!box.closest('#viewer');
  const scale = inViewer && view.actual ? 1 : Math.min(1, space / width);
  const height = inViewer ? box.clientHeight / scale : width < 600 ? width * 1.6 : width * 0.625;
  if (!inViewer) box.style.height = `${height * scale}px`;
  const frame = box.firstElementChild;
  Object.assign(frame.style, {width:`${width}px`, height:`${height}px`, transform:`scale(${scale})`, marginLeft:`${Math.max(0, (space - width * scale) / 2)}px`});
}
let frameSizes = null;
function fitFrames(root) {
  const boxes = root.querySelectorAll?.('.page-frame') || [];
  if (!boxes.length) return;
  frameSizes ||= new ResizeObserver(entries => { for (const entry of entries) fitFrame(entry.target); });
  for (const box of boxes) { frameSizes.observe(box); fitFrame(box); }
}

// Full screen viewer. State survives flips so the same spot stays compared.
const view = {q:null, grid:null, letter:'a', view:'', actual:false, side:false, source:null, pan:null, pageTop:0, syncing:false, picked:'', choose:null};

// choose(letter) is called when the user picks an option without leaving the viewer.
function openViewer(q, index, source, picked, choose) {
  const p = q.images[index];
  Object.assign(view, {q, grid:comparisonGrid(q), letter:p.option || (index ? 'b' : 'a'), view:p.view || '', actual:false, side:false, source, pan:null, pageTop:0, picked, choose});
  $('#viewer').showModal();
  buildStage();
  $('#viewer-close').focus();
}

function buildStage() {
  const {grid} = view;
  $('#viewer-stage').innerHTML = grid.letters.map(letter => {
    const p = grid.cell(letter, view.view);
    return `<div class="pane" data-letter="${letter}"><span class="pane-label" aria-hidden="true">${upper(letter)}</span><div class="scroller">${p ? mediaHTML(p) : `<p class="pane-missing">Nothing to show for ${upper(letter)} in this view</p>`}</div></div>`;
  }).join('');
  $('#viewer-options').innerHTML = grid.letters.map((letter, i) => `<button data-go="${letter}" aria-label="Show option ${upper(letter)}" ${i < 9 ? `aria-keyshortcuts="${i + 1}"` : ''}>${upper(letter)}${i < 9 ? `<kbd>${i + 1}</kbd>` : ''}</button>`).join('');
  $('#viewer-prev-view').hidden = $('#viewer-next-view').hidden = grid.views.length < 2;
  for (const scroller of scrollers()) {
    scroller.addEventListener('scroll', () => syncScroll(scroller));
    scroller.querySelector('img')?.addEventListener('load', () => {layoutSide(); if (view.actual) restorePan();});
    scroller.querySelector('iframe')?.addEventListener('load', event => scrollPage(event.target));
  }
  updateViewer();
  fitFrames($('#viewer-stage'));
}

const scrollers = () => [...document.querySelectorAll('#viewer-stage .scroller')];
const visibleScrollers = () => scrollers().filter(s => !s.parentElement.hidden);

// Side by side: as many columns as shows the pictures largest.
function layoutSide() {
  const stage = $('#viewer-stage');
  const n = view.grid.letters.length;
  let columns = 1;
  if (view.side) {
    const img = stage.querySelector('img');
    const {clientWidth:w, clientHeight:h} = stage;
    const page = Number(stage.querySelector('.page-frame')?.dataset.width);
    const ratio = img?.naturalWidth ? img.naturalWidth / img.naturalHeight : page && page < 600 ? 0.6 : 1.6;
    let best = 0;
    for (let c = 1; c <= n; c++) {
      const size = Math.min(w / c, h / Math.ceil(n / c) * ratio);
      if (size > best + 1) {best = size; columns = c;}
    }
  }
  stage.style.gridTemplateColumns = `repeat(${columns},minmax(0,1fr))`;
  stage.style.gridTemplateRows = `repeat(${view.side ? Math.ceil(n / columns) : 1},minmax(0,1fr))`;
}

function updateViewer() {
  const {grid, q} = view;
  const stage = $('#viewer-stage');
  stage.classList.toggle('side', view.side);
  stage.classList.toggle('actual', view.actual);
  for (const pane of stage.querySelectorAll('.pane')) pane.hidden = !view.side && pane.dataset.letter !== view.letter;
  layoutSide();
  const p = grid.cell(view.letter, view.view);
  const option = q.options[view.letter.charCodeAt(0) - 97] || '';
  const viewName = view.view ? ` · ${view.view}` : '';
  $('#viewer-label').textContent = view.side ? `${upper(grid.letters[0])} to ${upper(grid.letters.at(-1))}${viewName}` : `${upper(view.letter)}${viewName}`;
  $('#viewer-detail').textContent = view.side ? 'Side by side' : `${option}${p && !p.alt.startsWith(option) ? ` · ${p.alt}` : ''}`;
  for (const b of $('#viewer-options').children) b.setAttribute('aria-pressed', !view.side && b.dataset.go === view.letter);
  $('#viewer-zoom').firstChild.textContent = view.actual ? 'Fit to screen' : 'Actual size';
  $('#viewer-zoom').setAttribute('aria-pressed', view.actual);
  $('#viewer-side').firstChild.textContent = view.side ? 'One at a time' : 'Side by side';
  $('#viewer-side').setAttribute('aria-pressed', view.side);
  $('#viewer-choose').hidden = !view.choose || view.side;
  $('#viewer-choose').textContent = view.picked === view.letter ? `${upper(view.letter)} is chosen` : `Choose ${upper(view.letter)}`;
  $('#viewer-choose').disabled = view.picked === view.letter;
  for (const box of stage.querySelectorAll('.page-frame')) fitFrame(box);
  if (view.actual) restorePan();
  // A hidden page can't scroll, so it catches up when it is shown.
  requestAnimationFrame(() => stage.querySelectorAll('.pane:not([hidden]) iframe').forEach(scrollPage));
}

function restorePan() {
  view.syncing = true;
  for (const s of visibleScrollers()) {
    if (!view.pan) {
      const img = s.querySelector('img');
      if (img && !img.complete) continue;
      view.pan = {left:(s.scrollWidth - s.clientWidth) / 2, top:(s.scrollHeight - s.clientHeight) / 2};
    }
    s.scrollLeft = view.pan.left;
    s.scrollTop = view.pan.top;
  }
  requestAnimationFrame(() => {view.syncing = false;});
}

function syncScroll(scroller) {
  if (!view.actual || view.syncing || scroller.parentElement.hidden) return;
  view.pan = {left:scroller.scrollLeft, top:scroller.scrollTop};
  if (!view.side) return;
  view.syncing = true;
  for (const other of visibleScrollers()) if (other !== scroller) {other.scrollLeft = view.pan.left; other.scrollTop = view.pan.top;}
  requestAnimationFrame(() => {view.syncing = false;});
}

const scrollPage = frame => frame.contentWindow?.postMessage({qior:'scroll', top:view.pageTop}, '*');

function flip(step) {
  const letters = view.grid.letters;
  goTo(letters[(letters.indexOf(view.letter) + step + letters.length) % letters.length]);
}
function goTo(letter) {
  if (!view.grid.letters.includes(letter)) return;
  Object.assign(view, {letter, side:false});
  updateViewer();
}
function changeView(step) {
  const views = view.grid.views;
  if (views.length < 2) return;
  Object.assign(view, {view:views[(views.indexOf(view.view) + step + views.length) % views.length], pan:null, pageTop:0});
  buildStage();
}
function toggleActual() {view.actual = !view.actual; updateViewer();}
function toggleSide() {view.side = !view.side; updateViewer();}

function viewerKey(key) {
  const act = {ArrowLeft:() => flip(-1), ArrowRight:() => flip(1), ArrowUp:() => changeView(-1), ArrowDown:() => changeView(1), z:toggleActual, s:toggleSide}[key.length === 1 ? key.toLowerCase() : key]
    || (/^[1-9]$/.test(key) ? () => goTo(view.grid.letters[Number(key) - 1]) : null);
  act?.();
  return !!act;
}
$('#viewer').addEventListener('keydown', e => {
  if (!e.altKey && !e.ctrlKey && !e.metaKey && viewerKey(e.key)) e.preventDefault();
});
// Pages report their scrolling and the viewer's keys, since both stay inside their frame.
window.addEventListener('message', e => {
  const frames = [...document.querySelectorAll('#viewer-stage iframe')];
  const from = frames.find(frame => frame.contentWindow === e.source);
  if (!from || !e.data) return;
  if (e.data.qior === 'scroll' && Number.isFinite(e.data.top) && !from.closest('.pane').hidden) {
    view.pageTop = e.data.top;
    for (const frame of frames) if (frame !== from) scrollPage(frame);
  }
  if (e.data.qior === 'key' && e.data.key === 'Escape') $('#viewer').close();
  else if (e.data.qior === 'key' && typeof e.data.key === 'string') viewerKey(e.data.key);
});
$('#viewer-prev').onclick = () => flip(-1);
$('#viewer-next').onclick = () => flip(1);
$('#viewer-prev-view').onclick = () => changeView(-1);
$('#viewer-next-view').onclick = () => changeView(1);
$('#viewer-zoom').onclick = toggleActual;
$('#viewer-side').onclick = toggleSide;
$('#viewer-close').onclick = () => $('#viewer').close();
$('#viewer-choose').onclick = () => {const {choose, letter} = view; $('#viewer').close(); choose(letter);};
$('#viewer-options').addEventListener('click', e => {const b = e.target.closest('[data-go]'); if (b) goTo(b.dataset.go);});
$('#viewer-stage').addEventListener('click', e => {
  if (!view.side || view.actual) return;
  const pane = e.target.closest('.pane');
  if (pane) goTo(pane.dataset.letter);
});
let drag = null;
$('#viewer-stage').addEventListener('pointerdown', e => {
  const s = e.target.closest('.scroller');
  if (!s || e.button !== 0 || !e.isPrimary) return;
  drag = {s, x:e.clientX, y:e.clientY, left:s.scrollLeft, top:s.scrollTop, swipe:!view.actual};
  if (drag.swipe) return;
  s.setPointerCapture(e.pointerId);
  s.classList.add('dragging');
});
$('#viewer-stage').addEventListener('pointermove', e => {
  if (!drag || drag.swipe) return;
  drag.s.scrollLeft = drag.left - (e.clientX - drag.x);
  drag.s.scrollTop = drag.top - (e.clientY - drag.y);
});
const endDrag = e => {
  if (!drag) return;
  drag.s.classList.remove('dragging');
  const dx = e.clientX - drag.x;
  if (drag.swipe && !view.side && e.type === 'pointerup' && Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(e.clientY - drag.y)) flip(dx < 0 ? 1 : -1);
  drag = null;
};
$('#viewer-stage').addEventListener('pointerup', endDrag);
$('#viewer-stage').addEventListener('pointercancel', endDrag);
window.addEventListener('resize', () => {if ($('#viewer').open) layoutSide();});
$('#viewer').addEventListener('close', () => {
  $('#viewer-stage').innerHTML = '';
  const s = view.source;
  const target = s && (document.contains(s.el) ? s.el : document.querySelector(`[data-id="${CSS.escape(s.id)}"] [data-zoom="${s.index}"]`));
  target?.focus({preventScroll:true});
  view.q = null;
});
