import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {expandFiles, validatePacket} from '../skills/qior/scripts/logic.mjs';
import {embedFiles} from '../skills/qior/scripts/render.mjs';
import {openPool} from '../skills/qior/scripts/pool-store.mjs';

const exec = promisify(execFile);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ask = options => ({id:'1', key:'pick', question:'Which one?', implications:'It ships.', options});
const packet = q => ({id:'p', revision:1, title:'T', questions:[q]});
async function folder(work) {
  const dir = await mkdtemp(join(tmpdir(), 'qior-compare-'));
  try { return await work(dir); } finally { await rm(dir, {recursive:true, force:true, maxRetries:5, retryDelay:100}); }
}

test('an option can simply name its file, or one file per view', () => {
  const q = expandFiles(ask([{text:'Quiet', file:'a.png'}, {text:'Dense', files:{'Desktop 1280':'b.html', 'Phone 390':{path:'c.html', alt:'Small'}}}]));
  assert.equal(q.kind, 'comparison');
  assert.deepEqual(q.options, ['Quiet','Dense']);
  assert.deepEqual(q.images, [{path:'a.png', alt:'Quiet', option:'a'}, {path:'b.html', alt:'Dense (Desktop 1280)', option:'b', view:'Desktop 1280'}, {path:'c.html', alt:'Small', option:'b', view:'Phone 390'}]);
  assert.throws(() => validatePacket(packet(ask(['1','2','3','4','5']))), /2–4 options/);
  const page = {html:'<p>Hi</p>', alt:'P'};
  const views = validatePacket(packet({...ask(['A','B']), kind:'comparison', images:[{...page, option:'a', view:'Phone 390'}, {...page, option:'b', view:'Phone 390', width:500}]})).questions[0].images;
  assert.deepEqual(views.map(v => v.width), [390, 500]);
});

test('a page brings its local styles, scripts, pictures and fonts, and says what it can’t bring', () => folder(async dir => {
  await mkdir(join(dir, 'assets'));
  await writeFile(join(dir, 'assets', 'dot.png'), png);
  await writeFile(join(dir, 'assets', 'base.css'), 'b{color:red}');
  await writeFile(join(dir, 'assets', 'app.css'), '@import "base.css"; body{background:url(dot.png)}');
  await writeFile(join(dir, 'assets', 'app.js'), 'document.title="</script>"');
  await writeFile(join(dir, 'secret.txt'), 'SECRET');
  await writeFile(join(dir, 'page.html'), `<link rel="stylesheet" href="assets/app.css?v=2"><script src="/assets/app.js"></script><img src='assets/dot.png'><img src="secret.txt"><img src="gone.png"><script src="https://cdn.example/x.js"></script>`);
  const questions = [ask([{text:'Page', file:'page.html'}, {text:'Picture', file:'assets/dot.png'}])];
  const warnings = await embedFiles(questions, dir);
  const {html} = questions[0].images[0];
  assert.match(html, /b\{color:red\}[\s\S]*background:url\("data:image\/png;base64,/);
  assert.ok(html.includes('document.title="<\\/script>"'));
  assert.equal(html.match(/data:image\/png/g).length, 2);
  assert.ok(!html.includes('SECRET'));
  assert.equal(warnings.length, 2);
  assert.match(warnings.join(), /cdn\.example.*blocked/);
  assert.match(warnings.join(), /gone\.png/);
  await writeFile(join(dir, 'photo.heic'), 'x');
  await assert.rejects(embedFiles([ask([{text:'P', file:'photo.heic'}, 'B'])], dir), /Convert HEIC/);
  await assert.rejects(embedFiles([ask([{text:'P', file:'nope.png'}, 'B'])], dir), /No file at/);
}));

test('compare builds a sheet from ten files in one command', () => folder(async dir => {
  const files = await Promise.all(Array.from({length:10}, async (_, i) => { await writeFile(join(dir, `photo ${i}.jpg`), png); return `photo ${i}.jpg`; }));
  const cli = fileURLToPath(new URL('../skills/qior/scripts/qior.mjs', import.meta.url));
  await exec(process.execPath, [cli, 'compare', ...files.slice(0, 9), 'Last one=photo 9.jpg', '--ask', 'Which photo?', '--out', 'out.html'], {cwd:dir});
  const made = JSON.parse((await readFile(join(dir, 'out.html'), 'utf8')).match(/id="packet-data">([\s\S]*?)<\/script>/)[1]).questions[0];
  assert.equal(made.images.length, 10);
  assert.deepEqual([made.options[0], made.options[9], made.images[9].option], ['photo 0','Last one','j']);
  await assert.rejects(exec(process.execPath, [cli, 'compare', files[0], '--out', 'x.html'], {cwd:dir}), /at least two/);
}));

test('large photos stay out of the question record, and a changed file is a new revision', () => folder(async dir => {
  await writeFile(join(dir, 'big.jpg'), randomBytes(18 * 1024 * 1024));
  await writeFile(join(dir, 'b.png'), png);
  const pool = await openPool(':memory:');
  const update = async () => { const questions = [ask([{text:'Big', file:'big.jpg'}, {text:'Small', file:'b.png'}])]; await embedFiles(questions, dir); return pool.update({project:'Demo', questions}); };
  assert.deepEqual((await update()).added, ['pick']);
  assert.deepEqual((await update()).unchanged, ['pick']);
  const [item] = pool.view().items;
  assert.ok(JSON.stringify(item).length < 2000);
  assert.equal(pool.file(item.images[0].src.split('/').pop()).bytes.length, 18 * 1024 * 1024);
  await writeFile(join(dir, 'b.png'), Buffer.concat([png, png]));
  assert.deepEqual((await update()).changed, ['pick']);
  pool.close();
}));
