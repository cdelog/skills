import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {bundle} from './render.mjs';

test('question sheets escape text and link only HTTPS URLs', async () => {
  const packet = {id:'links', revision:1, title:'Links', questions:[{
    id:'1', kind:'question', question:'Which page?',
    implications:'<script> https://example.org/a?x=1&y=2).,;',
    options:['See https://example.org/b', 'javascript:alert(1) or http://example.org']
  }]};
  const html = await bundle(packet);
  const questions = {addEventListener() {}};
  const document = {querySelector: selector => selector === '#questions' ? questions :
    {textContent:JSON.stringify(packet), addEventListener() {}}};
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {document, window:questions, URL});
  const body = questions.innerHTML;
  assert.ok(body.includes('&lt;script&gt; <a href="https://example.org/a?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">https://example.org/a?x=1&amp;y=2</a>).,;'));
  assert.ok(body.includes('See <a href="https://example.org/b"'));
  assert.equal(body.match(/<a /g).length, 2);
  assert.ok(body.includes('javascript:alert(1) or http://example.org'));
});
