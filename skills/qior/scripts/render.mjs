import {readFile} from 'node:fs/promises';
import {resolve, extname, dirname, basename} from 'node:path';
import {validatePacket, expandFiles} from './logic.mjs';

const LIMIT = 20 * 1024 * 1024;
const IMAGES = {'.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif', '.avif':'image/avif', '.svg':'image/svg+xml'};
const FONTS = {'.woff2':'font/woff2', '.woff':'font/woff', '.ttf':'font/ttf', '.otf':'font/otf'};
const MEDIA = {...IMAGES, ...FONTS, '.mp4':'video/mp4', '.webm':'video/webm', '.mp3':'audio/mpeg'};

export function safeJSON(data) {
  return JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, c => '\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}

async function readLimited(path) {
  const bytes = await readFile(path).catch(error => { throw Error(error.code === 'ENOENT' ? `No file at ${path}` : error.message); });
  if (bytes.length > LIMIT) throw Error(`${basename(path)} is over 20 MB. Save a smaller copy.`);
  return bytes;
}

async function replaceAsync(text, pattern, work) {
  const results = await Promise.all([...text.matchAll(pattern)].map(match => work(...match)));
  let i = 0;
  return text.replace(pattern, () => results[i++]);
}

// Lets compared pages scroll together and passes the viewer's keys out of the frame.
const BRIDGE = `<script>(()=>{let at=0;const send=m=>parent.postMessage(m,'*');
addEventListener('scroll',()=>{if(Math.abs(scrollY-at)>1){at=scrollY;send({qior:'scroll',top:at})}},{passive:true});
addEventListener('message',e=>{if(e.source===parent&&e.data&&e.data.qior==='scroll'){scrollTo({top:e.data.top,behavior:'instant'});at=scrollY}});
addEventListener('keydown',e=>{if(!e.defaultPrevented&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.target.closest('input,textarea,select,[contenteditable]')&&/^(Escape|ArrowLeft|ArrowRight|[1-9zs])$/i.test(e.key))send({qior:'key',key:e.key})})})()</script>`;

// Folds a page's local styles, scripts, pictures and fonts into the page, since the sandbox loads nothing.
async function loadPage(path, warn) {
  const local = (reference, base) => /^(?:data:|blob:|#|about:|javascript:|mailto:)/i.test(reference) ? null
    : /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(reference) ? (warn(`${basename(path)} loads ${reference} from the internet, which is blocked. Save a copy next to the page.`), null)
    : resolve(base, '.' + (reference.startsWith('/') ? '' : '/') + decodeURI(reference.replace(/[?#].*$/, '')));
  const read = async (reference, base, types) => {
    const file = local(reference.trim(), base);
    if (!file) return null;
    if (!Object.hasOwn(types, extname(file).toLowerCase())) return null;
    try { return {file, bytes:await readLimited(file)}; }
    catch (error) { warn(`${basename(path)}: ${error.message}`); return null; }
  };
  const dataURL = async (reference, base) => {
    const found = await read(reference, base, MEDIA);
    return found && `data:${MEDIA[extname(found.file).toLowerCase()]};base64,${found.bytes.toString('base64')}`;
  };
  const css = async (text, base) => {
    const imported = await replaceAsync(text, /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?\s*;/g, async (all, reference) => {
      const found = await read(reference, base, {'.css':1});
      return found ? css(found.bytes.toString('utf8'), dirname(found.file)) : '';
    });
    return replaceAsync(imported, /url\(\s*(["']?)([^"')]+)\1\s*\)/g, async (all, quote, reference) => {
      const url = await dataURL(reference, base);
      return url ? `url("${url}")` : all;
    });
  };
  const attribute = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m && (m[1] ?? m[2] ?? m[3]); };
  const base = dirname(path);
  let html = (await readLimited(path)).toString('utf8').replace(/^\uFEFF/, '');
  html = await replaceAsync(html, /<style\b([^>]*)>([\s\S]*?)<\/style>/gi, async (all, attributes, text) => `<style${attributes}>${await css(text, base)}</style>`);
  html = await replaceAsync(html, /<link\b[^>]*>/gi, async tag => {
    if (!/\bstylesheet\b/i.test(attribute(tag, 'rel') ?? '')) return tag;
    const found = await read(attribute(tag, 'href') ?? '', base, {'.css':1});
    return found ? `<style>${(await css(found.bytes.toString('utf8'), dirname(found.file))).replace(/<\/style/gi, '<\\/style')}</style>` : tag;
  });
  html = await replaceAsync(html, /<script\b[^>]*\ssrc\s*=[^>]*>\s*<\/script>/gi, async tag => {
    const found = await read(attribute(tag, 'src'), base, {'.js':1, '.mjs':1});
    if (!found) return tag;
    const code = found.bytes.toString('utf8');
    if (/^\s*import\b[^(]*["']\.{0,2}\//m.test(code)) warn(`${basename(path)}: ${basename(found.file)} imports other files. Bundle it into one script first.`);
    const type = attribute(tag, 'type') || (/\sdefer\b/i.test(tag) ? 'module' : '');
    return `<script${type ? ` type="${type}"` : ''}>${code.replace(/<\/script/gi, '<\\/script')}</script>`;
  });
  html = await replaceAsync(html, /(<(?:img|source|video|audio|image)\b[^>]*?\s(?:src|poster|href|xlink:href)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, async (all, start, a, b) => {
    const url = await dataURL(a ?? b, base);
    return url ? `${start}"${url}"` : all;
  });
  if (Buffer.byteLength(html) > LIMIT) throw Error(`${basename(path)} is over 20 MB with its files folded in.`);
  return html + BRIDGE;
}

// Turns file paths into embedded pictures and pages. Returns warnings about anything a page will miss.
export async function embedFiles(questions, baseDir) {
  const warnings = new Set();
  for (const [i, raw] of (questions || []).entries()) {
    const q = questions[i] = expandFiles(raw);
    for (const img of q?.images || []) {
      if (!img?.path) continue;
      if (img.src || img.html) throw Error('Supply either a path or embedded content, not both.');
      const path = resolve(baseDir, img.path), type = extname(path).toLowerCase();
      if (type === '.html' || type === '.htm') img.html = await loadPage(path, text => warnings.add(text));
      else if (IMAGES[type]) img.src = `data:${IMAGES[type]};base64,${(await readLimited(path)).toString('base64')}`;
      else throw Error(`${basename(path)}: use an HTML page or a PNG, JPEG, WebP, GIF, AVIF or SVG picture.${/heic|heif/.test(type) ? ' Convert HEIC photos to JPEG first.' : ''}`);
      delete img.path;
    }
  }
  return [...warnings];
}

const asset = name => readFile(new URL(name, import.meta.url), 'utf8');
export const browserLogic = async () => (await asset('./logic.mjs')).replace(/^export /gm, '');

export async function bundle(input, baseDir = process.cwd(), warnings = []) {
  const raw = structuredClone(input);
  warnings.push(...await embedFiles(raw?.questions, baseDir));
  const packet = raw === null ? null : validatePacket(raw);
  const [template, style, viewer, shared, app, logic] = await Promise.all([...['template.html','style.css','viewer.html','shared.js','app.js'].map(f => asset(`../assets/${f}`)), browserLogic()]);
  return template.replace(/%%(STYLE|VIEWER|DATA|LOGIC|SHARED|APP)%%/g, (_, part) => ({STYLE:style, VIEWER:viewer, DATA:safeJSON(packet), LOGIC:logic, SHARED:shared, APP:app})[part]);
}
