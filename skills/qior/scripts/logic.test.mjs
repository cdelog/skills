// Run: node --test "<skill-root>/scripts/logic.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {validatePacket, comparisonGrid, receiptText, buildReceipt, restoreSession} from './logic.mjs';
import {bundle} from './render.mjs';

const src = 'data:image/png;base64,AAAA';
const pic = (option, view, alt = `${option} ${view}`) => ({src, alt, ...(option ? {option} : {}), ...(view ? {view} : {})});
const packet = (images, options = ['One', 'Two', 'Three']) => ({id:'p', revision:1, title:'T', questions:[{id:'Q7', kind:'comparison', question:'Which?', implications:'It matters.', options, images}]});
const fails = (images, pattern, options) => assert.throws(() => validatePacket(packet(images, options)), pattern);

test('legacy two-image comparison still maps A then B by position', () => {
  const q = validatePacket(packet([pic(), pic()], ['One', 'Two'])).questions[0];
  assert.deepEqual(q.images.map(i => Object.keys(i).sort()), [['alt', 'src'], ['alt', 'src']]);
  const grid = comparisonGrid(q);
  assert.deepEqual(grid.letters, ['a', 'b']);
  assert.deepEqual(grid.views, ['']);
  assert.equal(grid.cell('b', '').index, 1);
});

test('legacy comparison needs exactly two images', () => {
  fails([pic()], /Question Q7: a comparison without option letters needs exactly two images/);
  fails([pic(), pic(), pic()], /exactly two images/);
});

test('three options by two views validates and lays out as a grid', () => {
  const images = ['a', 'b', 'c'].flatMap(o => [pic(o, 'Desktop'), pic(o, 'Phone')]);
  const q = validatePacket(packet(images)).questions[0];
  const grid = comparisonGrid(q);
  assert.deepEqual(grid.letters, ['a', 'b', 'c']);
  assert.deepEqual(grid.views, ['Desktop', 'Phone']);
  assert.equal(grid.cell('c', 'Phone').alt, 'c Phone');
});

test('once any image has an option, every image must', () => {
  fails([pic('a'), pic(), pic('c')], /Question Q7, image 2 \(.*\): give every image an option/);
});

test('option letters stay within the options count', () => {
  fails([pic('a'), pic('b'), pic('d', undefined, 'Dark')], /Question Q7, image 3 \(Dark\): option must be a lowercase letter from a to c/);
  fails([pic('a'), pic('B'), pic('c')], /image 2 .*from a to c/);
});

test('every option has at least one picture', () => {
  fails([pic('a', 'X'), pic('b', 'X'), pic('a', 'Y')], /Question Q7: option c has no picture/);
});

test('one picture per option and view', () => {
  fails([pic('a', 'X'), pic('b', 'X'), pic('c', 'X'), pic('b', 'X', 'dup')], /Question Q7, image 4 \(dup\): option b already has a picture for the view "X"/);
  fails([pic('a'), pic('b'), pic('c'), pic('a', undefined, 'again')], /image 4 \(again\): option a already has a picture with no view/);
});

test('2 to 24 pictures', () => {
  const many = Array.from({length:25}, (_, i) => pic('abcd'[i % 4], `V${Math.floor(i / 4)}`));
  fails(many, /Question Q7: a comparison takes 2 to 24 images/, ['1', '2', '3', '4']);
  fails([pic('a')], /2 to 24 images/, ['1', '2']);
});

test('a view needs option letters', () => {
  fails([pic(undefined, 'X'), pic()], /image 1 .*a view needs an option letter/, ['1', '2']);
});

test('regular questions take no images', () => {
  const p = packet([pic(), pic()]);
  p.questions[0].kind = 'question';
  assert.throws(() => validatePacket(p), /only comparisons take images/);
});

test('answers for a four-option comparison copy back like any question', () => {
  const images = ['a', 'b', 'c', 'd'].map(o => pic(o));
  const p = validatePacket(packet(images, ['1', '2', '3', 'Four']));
  assert.equal(receiptText(p, {Q7:{type:'option', value:'d', note:'Best'}}), 'Q7: d | Comment: "Best"');
  assert.equal(buildReceipt(p, {Q7:{type:'option', value:'d'}}).responses[0].decision, 'Four');
  assert.throws(() => receiptText(validatePacket(packet(images.slice(0, 3))), {Q7:{type:'option', value:'d'}}), /Invalid option/);
});

test('a saved session of a tagged comparison restores', () => {
  const p = validatePacket(packet(['a', 'b', 'c'].map(o => pic(o, 'X'))));
  const r = restoreSession({format:'qior.session.v1', packet:p, answers:{Q7:{type:'option', value:'c'}}});
  assert.equal(r.answers.Q7.value, 'c');
});

test('the bundled examples render', async () => {
  for (const name of ['questions.json', 'compare.json']) {
    const file = fileURLToPath(new URL(`../examples/${name}`, import.meta.url));
    const {readFile} = await import('node:fs/promises');
    const html = await bundle(JSON.parse(await readFile(file, 'utf8')), fileURLToPath(new URL('../examples/', import.meta.url)));
    assert.match(html, /<dialog id="viewer"/);
  }
});
