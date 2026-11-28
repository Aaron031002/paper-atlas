import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHtml } from '../scripts/lib/html.mjs';
import { extractBlocks, PLACEHOLDER } from '../scripts/lib/fulltext/extract.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const mini = fs.readFileSync(path.join(here, 'fixtures', 'latexml-mini.html'), 'utf8');
const { title, blocks } = extractBlocks(parseHtml(mini), { pageUrl: 'https://arxiv.org/html/2401.00001' });
const byType = (t) => blocks.filter((b) => b.type === t);
const para = (needle) => blocks.find((b) => b.type === 'paragraph' && b.text.includes(needle));

test('title, abstract and numbered section headings', () => {
  assert.equal(title, 'A Tiny Paper About Widgets');
  const headings = byType('heading');
  assert.deepEqual(headings.map((h) => [h.level, h.number, h.text]), [
    [0, '', 'A Tiny Paper About Widgets'],
    [1, '', 'Abstract'],
    [1, '1', 'Introduction'],
    [1, '2', 'Results'],
    [2, '2.1', 'Main table'],
    [1, 'Appendix A', 'More widgets'],
  ]);
  assert.equal(para('We study').abstract, true);
});

test('inline math, citations and code become placeholders', () => {
  const p = para('Widgets matter');
  assert.equal(p.text, `Widgets matter ${PLACEHOLDER(1)}. A widget has weight ${PLACEHOLDER(2)} and runs ${PLACEHOLDER(3)}.${PLACEHOLDER(4)} See Figure 1.`);
  assert.deepEqual(p.inline['1'], { type: 'cite', text: '(Doe et al., 2020)' });
  assert.equal(p.inline['2'].type, 'math');
  assert.equal(p.inline['2'].tex, 'w\\in\\mathbb{R}');
  assert.deepEqual(p.inline['3'], { type: 'code', text: 'make widget' });
  assert.equal(p.inline['4'].type, 'note');
});

test('MathML keeps presentation markup only', () => {
  const { mathml } = para('Widgets matter').inline['2'];
  assert.match(mathml, /^<math xmlns="http:\/\/www.w3.org\/1998\/Math\/MathML" display="inline">/);
  assert.ok(!mathml.includes('annotation'));
  assert.ok(!/\s(id|class)=/.test(mathml));
  assert.ok(mathml.includes('<mo>∈</mo>'));
});

test('footnotes become their own blocks right after their paragraph', () => {
  const i = blocks.indexOf(para('Widgets matter'));
  const note = blocks[i + 1];
  assert.equal(note.type, 'footnote');
  assert.equal(note.marker, '1');
  assert.equal(note.text, 'Widgets are made up for this test.');
  assert.ok(!para('Widgets matter').text.includes('made up'));
});

test('display equations keep their number', () => {
  const [eq] = byType('equation');
  assert.equal(eq.number, '(1)');
  assert.equal(eq.tex, 'w=2n');
  assert.match(eq.mathml, /display="block"/);
});

test('figures resolve image URLs and keep a translatable caption', () => {
  const [fig] = byType('figure');
  assert.equal(fig.label, 'Figure 1');
  assert.deepEqual(fig.images, ['https://arxiv.org/html/2401.00001v2/x1.png']);
  assert.equal(fig.caption, `A widget with ${PLACEHOLDER(1)} parts.`);
  assert.equal(fig.anchor, 'S1.F1');
});

test('tables are sanitized and captioned; empty layout tables are dropped', () => {
  assert.equal(byType('table').length, 1);
  const [table] = byType('table');
  assert.equal(table.label, 'Table 1');
  assert.equal(table.caption, 'Widget counts.');
  assert.ok(table.html.startsWith('<table>'));
  assert.ok(table.html.includes('<th class="ltx_align_left ltx_border_t">Kind</th>'));
  assert.ok(!table.html.includes('onclick'));
  assert.ok(table.html.includes('<math'));
});

test('list items carry their markers; references are skipped; appendix is marked', () => {
  assert.equal(para('First, widgets').marker, '•');
  assert.equal(para('First, widgets').list, 'bullet');
  assert.ok(!blocks.some((b) => (b.text || '').includes('J. Doe')));
  assert.equal(para('Large widgets').appendix, true);
});

test('block ids are unique and sequential', () => {
  assert.deepEqual(blocks.map((b) => b.id), blocks.map((_, i) => `b${String(i + 1).padStart(4, '0')}`));
});

// Real arXiv pages are not committed (they are other people's papers). Point
// ATLAS_FIXTURES at a folder of <name>/source.html files to run these.
const fixtureDir = process.env.ATLAS_FIXTURES;
test('real arXiv HTML pages', { skip: !fixtureDir && 'set ATLAS_FIXTURES to run' }, () => {
  for (const name of fs.readdirSync(fixtureDir)) {
    const file = path.join(fixtureDir, name, 'source.html');
    if (!fs.existsSync(file)) continue;
    const out = extractBlocks(parseHtml(fs.readFileSync(file, 'utf8')), { pageUrl: 'https://arxiv.org/html/0000.00000' });
    const paragraphs = out.blocks.filter((b) => b.type === 'paragraph');
    assert.ok(out.blocks.some((b) => b.type === 'heading' && b.level >= 1), `${name}: no section headings`);
    assert.ok(paragraphs.length >= 20, `${name}: only ${paragraphs.length} paragraphs`);
    for (const b of out.blocks) {
      for (const field of ['text', 'caption']) {
        const value = b[field];
        if (typeof value !== 'string') continue;
        assert.ok(!/<[a-z]|ltx_/.test(value), `${name} ${b.id}: markup left in ${field}: ${value.slice(0, 80)}`);
        for (const m of value.matchAll(/⟦(\d+)⟧/g)) assert.ok(b.inline?.[m[1]], `${name} ${b.id}: placeholder ${m[1]} has no inline`);
      }
    }
  }
});

test('a \\thanks footnote in the title stays out of the title text', () => {
  const html = '<article class="ltx_document"><h1 class="ltx_title ltx_title_document">Widgets Rule<span class="ltx_note ltx_role_thanks"><sup class="ltx_note_mark">†</sup><span class="ltx_note_outer"><span class="ltx_note_content"><sup class="ltx_note_mark">†</sup>Work done at Acme.</span></span></span></h1><div class="ltx_para"><p class="ltx_p">One.</p></div></article>';
  const { title } = extractBlocks(parseHtml(html), { pageUrl: 'https://arxiv.org/html/x' });
  assert.equal(title, 'Widgets Rule');
});
