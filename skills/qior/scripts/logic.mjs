export const PAGE_WIDTH = 1280;

// The short way to compare: each option names its own file, or one file per view.
//   {"text": "Quiet layout", "file": "a.png"}
//   {"text": "Dense layout", "files": {"Desktop 1280": "b.html", "Phone 390": "b-phone.png"}}
// This turns it into options and images, the form everything else reads.
export function expandFiles(q) {
  if (!Array.isArray(q?.options) || !q.options.some(o => o && typeof o === 'object')) return q;
  if (q.images) throw Error(`Question ${q.id ?? q.key}: put files on the options or in images, not both.`);
  const images = [];
  const options = q.options.map((o, i) => {
    if (typeof o === 'string') return o;
    if (o?.file !== undefined && o.files !== undefined) throw Error(`Question ${q.id ?? q.key}: an option takes file or files, not both.`);
    const files = o?.file !== undefined ? [['', o.file]] : Object.entries(o?.files ?? {});
    for (const [view, file] of files) {
      const entry = typeof file === 'string' ? {path:file} : {...file};
      images.push({...entry, alt:entry.alt || `${o.text}${view ? ` (${view})` : ''}`, option:String.fromCharCode(97 + i), ...(view ? {view} : {})});
    }
    return o?.text;
  });
  return {...q, options, ...(images.length ? {kind:'comparison', images} : {})};
}

const IMAGE = /^data:image\/(?:png|jpeg|webp|gif|avif|svg\+xml);base64,/;
const embedded = src => typeof src === 'string' && IMAGE.test(src) && src.length > src.indexOf(',') + 1 && !/[^A-Za-z0-9+/=]/.test(src.slice(src.indexOf(',') + 1));

export function validatePacket(input) {
  const requireText = (value, label) => {
    if (typeof value !== 'string' || !value.trim()) throw Error(`${label} must be text.`);
    return value.trim();
  };
  if (!input || typeof input !== 'object') throw Error('Supply a question packet.');
  const packet = {
    id: requireText(input.id, 'Packet ID'),
    revision: input.revision,
    title: requireText(input.title, 'Title'),
    origin: typeof input.origin === 'string' ? input.origin : '',
    questions: []
  };
  if (!Number.isSafeInteger(packet.revision) || packet.revision < 1) throw Error('Revision must be a positive integer.');
  if (!Array.isArray(input.questions) || !input.questions.length) throw Error('Supply at least one question.');
  const seen = new Set();
  packet.questions = input.questions.map(raw => {
    const q = {kind:'question', ...expandFiles(raw)};
    const id = String(q.id);
    if (!/^(?:Q)?[1-9]\d*$/i.test(id) || seen.has(id.toUpperCase())) throw Error('Use unique question IDs such as 1 or Q123.');
    seen.add(id.toUpperCase());
    if (!['question', 'comparison'].includes(q.kind)) throw Error(`Question ${id}: invalid kind.`);
    const question = requireText(q.question, 'Question');
    if (!question.endsWith('?')) throw Error(`Question ${id} must end with ?`);
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > (q.kind === 'comparison' ? 12 : 4)) throw Error(`Question ${id} needs 2–4 options, or up to 12 when it compares files.`);
    const options = q.options.map(o => requireText(o, 'Option'));
    const implications = requireText(q.implications, 'Implications');
    if (q.recommended !== undefined && typeof q.recommended !== 'boolean') throw Error('recommended must be true or false when supplied.');
    const recommended = q.recommended === true;
    const considerB = q.considerB == null || q.considerB === '' ? '' : requireText(q.considerB, 'Reason to consider B');
    if (considerB && (options.length !== 2 || recommended)) throw Error('A reason to consider B is only available for two options with no recommendation.');
    const images = q.images === undefined ? [] : q.images;
    if (!Array.isArray(images)) throw Error(`Question ${id}: images must be a list.`);
    if (q.kind === 'question' && images.length) throw Error(`Question ${id}: only comparisons take images.`);
    const tagged = images.some(img => img?.option !== undefined);
    if (q.kind === 'comparison' && !tagged && images.length !== 2) throw Error(`Question ${id}: a comparison without option letters needs exactly two images (A, then B). To compare more, give every image an option.`);
    if (tagged && (images.length < 2 || images.length > 24)) throw Error(`Question ${id}: a comparison takes 2 to 24 images.`);
    const pairs = new Set();
    const clean = images.map((img, n) => {
      const where = `Question ${id}, image ${n + 1}`;
      if (!img || typeof img !== 'object') throw Error(`${where}: supply an image object.`);
      const alt = requireText(img.alt, `${where}: description`);
      const isPage = typeof img.html === 'string' && img.html.trim() !== '';
      if (isPage === embedded(img.src)) throw Error(`${where} (${alt}): give the path of a local picture or HTML file. Web addresses are not accepted.`);
      const width = img.width ?? (Number(/\b(\d{3,4})\b/.exec(img.view ?? '')?.[1]) || PAGE_WIDTH);
      if (isPage && !(Number.isInteger(width) && width >= 240 && width <= 3840)) throw Error(`${where} (${alt}): width must be 240 to 3840 pixels.`);
      const media = isPage ? {html:img.html, width} : {src:img.src};
      if (img.view !== undefined && !tagged) throw Error(`${where} (${alt}): a view needs an option letter on every image.`);
      const view = img.view === undefined ? '' : requireText(img.view, `${where} (${alt}): view`);
      if (!tagged) return {...media, alt};
      const last = String.fromCharCode(96 + options.length);
      if (img.option === undefined) throw Error(`${where} (${alt}): give every image an option once any image has one.`);
      if (typeof img.option !== 'string' || !/^[a-l]$/.test(img.option) || img.option > last) throw Error(`${where} (${alt}): option must be a lowercase letter from a to ${last}.`);
      const key = `${img.option}\n${view}`;
      if (pairs.has(key)) throw Error(`${where} (${alt}): option ${img.option} already has a picture${view ? ` for the view "${view}"` : ' with no view'}.`);
      pairs.add(key);
      return {...media, alt, option:img.option, ...(view ? {view} : {})};
    });
    if (tagged) for (let i = 0; i < options.length; i++) {
      const letter = String.fromCharCode(97 + i);
      if (!clean.some(img => img.option === letter)) throw Error(`Question ${id}: option ${letter} has no picture.`);
    }
    return {id, kind:q.kind, question, implications, options, recommended, ...(considerB ? {considerB} : {}), images:clean};
  });
  return packet;
}

// Lays a comparison out as views (rows) by option letters (columns).
// Legacy images carry no option: the first is A and the second is B.
export function comparisonGrid(q) {
  const pics = q.images.map((img, i) => ({...img, index:i, option:img.option || (i ? 'b' : 'a'), view:img.view || ''}));
  const letters = [...new Set(pics.map(p => p.option))].sort();
  const views = [...new Set(pics.map(p => p.view))];
  return {letters, views, cell:(letter, view) => pics.find(p => p.option === letter && p.view === view) || null};
}

export function answerRecords(packet, answers) {
  return packet.questions.map(q => {
    const a = answers[q.id] || {};
    const note = typeof a.note === 'string' ? a.note.trim() : '';
    let type = a.type || 'unanswered';
    if (!['option','custom','clarify','defer','unanswered'].includes(type)) throw Error(`Invalid response for ${q.id}.`);
    if ((type === 'custom' || type === 'clarify') && !note) throw Error(`${q.id}: enter your ${type === 'clarify' ? 'clarification question' : 'custom answer'}.`);
    const record = {id:q.id, question:q.question, type};
    if (type === 'option') {
      const value = a.value;
      if (!/^[a-l]$/.test(value) || !q.options[value.charCodeAt(0)-97]) throw Error(`Invalid option for ${q.id}.`);
      record.option = value;
      record.decision = q.options[value.charCodeAt(0)-97];
    }
    if (note) record[type === 'custom' ? 'decision' : type === 'clarify' ? 'questionForAgent' : 'note'] = note;
    return record;
  });
}

export function buildReceipt(packet, answers) {
  return {format:'qior.answers.v1', packetId:packet.id, revision:packet.revision, origin:packet.origin, responses:answerRecords(packet, answers)};
}

export function receiptText(packet, answers) {
  const lines = [];
  for (const a of answerRecords(packet, answers)) {
    const prefix = `${a.id}: `;
    let response;
    if (a.type === 'option') response = a.option;
    if (a.type === 'custom') response = `Answer: ${JSON.stringify(a.decision)}`;
    if (a.type === 'clarify') response = `Question: ${JSON.stringify(a.questionForAgent)}`;
    if (a.type === 'defer') response = 'Decide later';
    if (a.type === 'unanswered') response = 'Unanswered';
    if (a.note) response += ` | ${a.type === 'unanswered' ? 'Draft comment' : 'Comment'}: ${JSON.stringify(a.note)}`;
    lines.push(prefix + response);
  }
  return lines.join('; ');
}

export function restoreSession(session) {
  if (session?.format !== 'qior.session.v1') throw Error('Choose a QIOR saved session.');
  const packet = validatePacket(session.packet);
  const answers = Object.create(null);
  for (const q of packet.questions) {
    const a = session.answers?.[q.id];
    if (a) answers[q.id] = {type:a.type || '', value:a.value || '', note:typeof a.note === 'string' ? a.note : ''};
  }
  // Preserve incomplete clarification drafts while validating every completed answer.
  answerRecords(packet, Object.fromEntries(Object.entries(answers).map(([id,a]) => [id, ['custom','clarify'].includes(a.type) && !a.note.trim() ? {...a,type:''} : a])));
  return {packet, answers};
}
