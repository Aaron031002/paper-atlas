import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml, find, findAll, hasClass, textOf, decodeEntities } from '../scripts/lib/html.mjs';

test('builds a nested tree with attributes', () => {
  const root = parseHtml('<div class="a b" id="x"><p>Hello <b>world</b></p></div>');
  const div = find(root, (n) => n.tag === 'div');
  assert.equal(div.attrs.id, 'x');
  assert.ok(hasClass(div, 'b'));
  assert.equal(textOf(div), 'Hello world');
  assert.equal(find(root, (n) => n.tag === 'b').parent.tag, 'p');
});

test('void and self-closing elements do not swallow their siblings', () => {
  const root = parseHtml('<p>a<img src="x.png">b<br>c<mspace width="1em"/>d</p>');
  const p = find(root, (n) => n.tag === 'p');
  assert.equal(textOf(p), 'abcd');
  assert.equal(find(root, (n) => n.tag === 'img').attrs.src, 'x.png');
  assert.equal(find(root, (n) => n.tag === 'mspace').children.length, 0);
});

test('comments, doctype and script contents are skipped', () => {
  const root = parseHtml('<!DOCTYPE html><!-- note <p>no</p> --><script>if (a<b) {}</script><p>yes</p>');
  assert.equal(findAll(root, (n) => n.tag === 'p').length, 1);
  assert.equal(textOf(root), 'yes');
});

test('decodes named and numeric entities in text and attributes', () => {
  const root = parseHtml('<a title="x &amp; y">1 &lt; 2 &#x1D41E; &#233; &nbsp;</a>');
  const a = find(root, (n) => n.tag === 'a');
  assert.equal(a.attrs.title, 'x & y');
  assert.equal(textOf(a), '1 < 2 𝐞 é  ');
  assert.equal(decodeEntities('&unknown; &amp;'), '&unknown; &');
});

test('stray closing tags and unclosed elements do not break parsing', () => {
  const root = parseHtml('<div><span>a</em></span><p>b</div><p>c');
  assert.equal(textOf(root), 'abc');
  assert.equal(findAll(root, (n) => n.tag === 'p').length, 2);
});

test('quoted attribute values may contain > and quotes of the other kind', () => {
  const root = parseHtml(`<math alttext="a>b 'q'" display='inline'><mi>a</mi></math>`);
  const math = find(root, (n) => n.tag === 'math');
  assert.equal(math.attrs.alttext, "a>b 'q'");
  assert.equal(math.attrs.display, 'inline');
});
