// Turns LaTeXML HTML (arXiv's HTML papers, ar5iv) into a flat list of blocks
// that can be translated one by one and shown side by side.
//
// Inline math, citations, code and footnote marks are replaced in the text by
// ⟦n⟧ placeholders, with the originals in `inline`, so a translator cannot
// mangle them. Math keeps a cleaned copy of LaTeXML's MathML, which browsers
// render natively.
import { find, findAll, hasClass, classesOf, textOf } from '../html.mjs';

export const PLACEHOLDER = (n) => `⟦${n}⟧`;
export const PLACEHOLDER_RE = /⟦(\d+)⟧/g;

const SKIP_TAGS = new Set(['nav', 'header', 'footer', 'button', 'svg', 'form', 'input', 'select', 'textarea']);
const SKIP_CLASSES = new Set([
  'ltx_authors', 'ltx_bibliography', 'ltx_page_navbar', 'ltx_page_footer', 'ltx_page_header', 'ltx_dates',
  'ltx_TOC', 'ltx_pagination', 'ltx_classification', 'ltx_ERROR', 'ltx_role_affiliation',
]);
const INLINE_TAGS = new Set([
  'span', 'a', 'math', 'cite', 'em', 'strong', 'b', 'i', 'u', 's', 'sup', 'sub', 'code', 'small', 'big', 'abbr',
  'q', 'tt', 'br', 'mark', 'time', 'var', 'kbd', 'samp', 'dfn', 'font', 'del', 'ins',
]);

const MATH_ELEMENTS = new Set([
  'math', 'mrow', 'mi', 'mn', 'mo', 'ms', 'mtext', 'mspace', 'msup', 'msub', 'msubsup', 'mfrac', 'msqrt', 'mroot',
  'mstyle', 'mpadded', 'mphantom', 'mover', 'munder', 'munderover', 'mtable', 'mtr', 'mtd', 'mlabeledtr',
  'mmultiscripts', 'mprescripts', 'none', 'menclose', 'merror',
]);
const MATH_ATTRS = new Set([
  'mathvariant', 'displaystyle', 'scriptlevel', 'stretchy', 'fence', 'separator', 'lspace', 'rspace', 'accent',
  'accentunder', 'columnalign', 'rowalign', 'columnspacing', 'rowspacing', 'columnlines', 'rowlines', 'frame',
  'width', 'height', 'depth', 'voffset', 'linethickness', 'minsize', 'maxsize', 'movablelimits', 'symmetric',
  'largeop', 'form', 'notation', 'columnspan', 'rowspan',
]);
const TABLE_ELEMENTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);
const TABLE_INLINE = new Set(['b', 'strong', 'i', 'em', 'sup', 'sub', 'br', 'u']);
const TABLE_CLASSES = /^ltx_(align_(left|center|right)|border_(t|b|l|r|tt|bb|ll|rr))$/;

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s) => escapeText(s).replace(/"/g, '&quot;');
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// ---------- MathML ----------

function serializeMathNode(node) {
  if (node.tag === null) return escapeText(node.text);
  if (node.tag === 'annotation' || node.tag === 'annotation-xml') return '';
  if (node.tag === 'semantics') {
    const first = node.children.find((c) => c.tag && c.tag !== 'annotation' && c.tag !== 'annotation-xml');
    return first ? serializeMathNode(first) : '';
  }
  const inner = node.children.map(serializeMathNode).join('');
  if (!MATH_ELEMENTS.has(node.tag)) return inner; // unknown element: keep its content only
  const attrs = Object.entries(node.attrs)
    .filter(([k]) => MATH_ATTRS.has(k))
    .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
    .join('');
  return `<${node.tag}${attrs}>${inner}</${node.tag}>`;
}

export function mathToString(node, display) {
  const mode = display || (node.attrs.display === 'block' ? 'block' : 'inline');
  const inner = node.children.map(serializeMathNode).join('');
  return `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${mode}">${inner}</math>`;
}

// ---------- inline text with placeholders ----------

const newInline = () => ({ text: '', inline: {}, n: 0, notes: [] });

function addPlaceholder(state, item) {
  state.n += 1;
  state.inline[state.n] = item;
  state.text += PLACEHOLDER(state.n);
}

function inlineNode(node, state) {
  if (node.tag === null) { state.text += node.text; return; }
  const cls = classesOf(node);
  if (cls.some((c) => SKIP_CLASSES.has(c)) || node.tag === 'img' || node.tag === 'svg' || node.tag === 'button') return;
  if (cls.includes('ltx_note_mark') || cls.includes('ltx_tag_note')) return;
  if (node.tag === 'math') {
    addPlaceholder(state, { type: 'math', tex: node.attrs.alttext || clean(textOf(node)), mathml: mathToString(node) });
    return;
  }
  if (node.tag === 'cite' || cls.includes('ltx_cite')) {
    addPlaceholder(state, { type: 'cite', text: clean(textOf(node)) });
    return;
  }
  if (cls.includes('ltx_note')) {
    const mark = find(node, (n) => hasClass(n, 'ltx_note_mark'));
    const marker = mark ? clean(textOf(mark)) : '*';
    const content = find(node, (n) => hasClass(n, 'ltx_note_content'));
    if (content) {
      const inner = newInline();
      for (const child of content.children) inlineNode(child, inner);
      const done = finishInline(inner);
      if (done.text) state.notes.push({ marker, ...done });
    }
    addPlaceholder(state, { type: 'note', text: marker });
    return;
  }
  if (node.tag === 'code' || cls.includes('ltx_verbatim') || cls.includes('ltx_font_typewriter') || cls.includes('ltx_url')) {
    const text = clean(textOf(node));
    if (text) addPlaceholder(state, { type: 'code', text });
    return;
  }
  if (node.tag === 'br') { state.text += ' '; return; }
  for (const child of node.children) inlineNode(child, state);
}

function finishInline(state) {
  const text = clean(state.text);
  return Object.keys(state.inline).length ? { text, inline: state.inline } : { text };
}

function inlineOf(nodes) {
  const state = newInline();
  for (const node of nodes) inlineNode(node, state);
  return { ...finishInline(state), notes: state.notes };
}

// ---------- tables ----------

function serializeTableNode(node) {
  if (node.tag === null) return escapeText(node.text);
  const cls = classesOf(node);
  if (cls.some((c) => SKIP_CLASSES.has(c)) || node.tag === 'img' || node.tag === 'svg') return '';
  if (node.tag === 'math') return mathToString(node, 'inline');
  const inner = node.children.map(serializeTableNode).join('');
  if (TABLE_ELEMENTS.has(node.tag)) {
    const kept = cls.filter((c) => TABLE_CLASSES.test(c));
    let attrs = kept.length && node.tag !== 'table' ? ` class="${kept.join(' ')}"` : '';
    for (const k of ['colspan', 'rowspan']) if (node.attrs[k] && /^\d+$/.test(node.attrs[k])) attrs += ` ${k}="${node.attrs[k]}"`;
    return `<${node.tag}${attrs}>${inner}</${node.tag}>`;
  }
  if (node.tag === 'br') return '<br>';
  if (TABLE_INLINE.has(node.tag)) return `<${node.tag}>${inner}</${node.tag}>`;
  return inner;
}

// ---------- blocks ----------

export function extractBlocks(root, { pageUrl } = {}) {
  const article = find(root, (n) => n.tag === 'article' && hasClass(n, 'ltx_document'))
    || find(root, (n) => hasClass(n, 'ltx_document'))
    || find(root, (n) => n.tag === 'body')
    || root;
  const blocks = [];
  let title = '';

  const push = (block) => {
    const clean = Object.fromEntries(Object.entries(block).filter(([, v]) => v !== undefined && v !== false));
    blocks.push({ id: `b${String(blocks.length + 1).padStart(4, '0')}`, ...clean });
  };
  const absolute = (src) => { try { return new URL(src, pageUrl).href; } catch { return src; } };
  const flags = (ctx) => ({ appendix: ctx.appendix || undefined, abstract: ctx.abstract || undefined });
  const pushNotes = (notes) => notes.forEach((note) => push({ type: 'footnote', marker: note.marker, text: note.text, inline: note.inline }));

  function paragraph(nodes, ctx, anchor) {
    const { text, inline, notes } = inlineOf(nodes);
    if (!text) { pushNotes(notes); return; }
    const item = ctx.item;
    push({
      type: 'paragraph', text, inline, anchor,
      list: item ? item.kind : undefined,
      marker: item && !item.used ? item.marker : undefined,
      depth: item ? item.depth : undefined,
      ...flags(ctx),
    });
    if (item) item.used = true;
    pushNotes(notes);
  }

  function heading(node, ctx) {
    if (hasClass(node, 'ltx_title_document')) {
      const { text, inline, notes } = inlineOf(node.children);
      // The plain title leaves out \thanks footnotes; their text follows as a footnote block.
      title = clean(text.replace(PLACEHOLDER_RE, (_, n) => (inline[n]?.type === 'note' ? '' : inline[n]?.text || inline[n]?.tex || '')));
      push({ type: 'heading', level: 0, number: '', text, inline });
      pushNotes(notes);
      return;
    }
    const tagSpan = node.children.find((c) => c.tag && hasClass(c, 'ltx_tag'));
    const rest = node.children.filter((c) => c !== tagSpan);
    const { text, inline, notes } = inlineOf(rest);
    let level = { h1: 1, h2: 1, h3: 2, h4: 3, h5: 4, h6: 4 }[node.tag];
    if (node.tag === 'h6' && classesOf(node).some((c) => /^ltx_title_(abstract|acknowledgements?|keywords)$/.test(c))) level = 1;
    let number = tagSpan ? clean(textOf(tagSpan)).replace(/[.:]$/, '') : '';
    let headingText = text;
    // Theorem-like titles ("Remark 1.") put everything in the tag; keep it as the text.
    if (number && !headingText.replace(PLACEHOLDER_RE, '').replace(/[\s.:()]/g, '')) {
      headingText = clean(`${number}${text}`);
      number = '';
    }
    if (headingText) push({ type: 'heading', level, number, text: headingText, inline, anchor: node.parent?.attrs?.id, ...flags(ctx) });
    pushNotes(notes);
  }

  function equations(node, ctx) {
    let rows = findAll(node, (n) => n.tag === 'tr' && hasClass(n, 'ltx_eqn_row'));
    if (!rows.length) rows = [node];
    for (const row of rows) {
      const maths = findAll(row, (n) => n.tag === 'math');
      if (!maths.length) continue;
      const tag = find(row, (n) => hasClass(n, 'ltx_tag_equation'));
      push({
        type: 'equation',
        mathml: maths.map((m) => mathToString(m, 'block')).join(''),
        tex: maths.map((m) => m.attrs.alttext || '').join(' ').trim(),
        number: tag ? clean(textOf(tag)) : '',
        anchor: row.attrs.id || node.attrs.id,
        ...flags(ctx),
      });
    }
  }

  function nearestFigure(n) {
    let p = n.parent;
    while (p && p.tag !== 'figure' && !hasClass(p, 'ltx_figure') && !hasClass(p, 'ltx_table')) p = p.parent;
    return p;
  }

  function figure(node, ctx) {
    const captions = findAll(node, (n) => n.tag === 'figcaption' || hasClass(n, 'ltx_caption'));
    const own = captions.find((c) => nearestFigure(c) === node) || captions[captions.length - 1];
    let label = '';
    let caption = { text: '', notes: [] };
    if (own) {
      const tagSpan = find(own, (n) => hasClass(n, 'ltx_tag'));
      label = tagSpan ? clean(textOf(tagSpan)).replace(/[:.]$/, '') : '';
      caption = inlineOf(own.children.filter((c) => c !== tagSpan));
      if (tagSpan && !own.children.includes(tagSpan)) {
        // The tag sits deeper inside the caption: drop it from the text instead.
        caption.text = clean(caption.text.replace(clean(textOf(tagSpan)), ''));
      }
    }
    // Raster images are <img>; vector figures often come as <object data="x.svg">. Inline <svg>
    // pictures are not kept: the reader links to the figure in the original instead.
    const images = findAll(node, (n) => (n.tag === 'img' && n.attrs.src) || (n.tag === 'object' && n.attrs.data))
      .map((n) => absolute(n.attrs.src || n.attrs.data));
    const tabulars = findAll(node, (n) => n.tag === 'table' && hasClass(n, 'ltx_tabular'))
      .filter((t) => !findAll(node, (n) => n !== t && n.tag === 'table' && hasClass(n, 'ltx_tabular') && findAll(n, (m) => m === t).length).length);
    const cls = classesOf(node);
    const isAlgorithm = cls.some((c) => /algorithm/.test(c)) || /^Algorithm/.test(label);
    const base = { label, caption: caption.text, inline: caption.inline, anchor: node.attrs.id, ...flags(ctx) };

    if (isAlgorithm) {
      const lines = findAll(node, (n) => hasClass(n, 'ltx_listingline')).map((l) => clean(textOf(l)));
      const body = lines.length ? lines.join('\n') : clean(textOf(node).replace(textOf(own || { tag: null, text: '' }), ''));
      push({ type: 'code', text: body, ...base });
    } else if (cls.includes('ltx_table') || (tabulars.length && !images.length)) {
      push({ type: 'table', html: tabulars.map(serializeTableNode).join(''), images: images.length ? images : undefined, ...base });
    } else {
      push({ type: 'figure', images, ...base });
    }
    pushNotes(caption.notes);
  }

  function list(node, ctx) {
    const kind = node.tag === 'ol' || hasClass(node, 'ltx_enumerate') ? 'number' : 'bullet';
    const depth = (ctx.item ? ctx.item.depth + 1 : 0);
    let pendingMarker = '';
    for (const child of node.children) {
      if (child.tag === 'dt') { pendingMarker = clean(textOf(child)); continue; }
      if (child.tag !== 'li' && child.tag !== 'dd') continue;
      const tagSpan = child.children.find((c) => c.tag && hasClass(c, 'ltx_tag'));
      const marker = tagSpan ? clean(textOf(tagSpan)) : pendingMarker || (kind === 'bullet' ? '•' : '');
      pendingMarker = '';
      const item = { kind: child.tag === 'dd' ? 'description' : kind, marker, used: false, depth };
      walkChildren({ ...child, children: child.children.filter((c) => c !== tagSpan) }, { ...ctx, item });
    }
  }

  function visit(node, ctx) {
    const { tag } = node;
    const cls = classesOf(node);
    if (SKIP_TAGS.has(tag) || cls.some((c) => SKIP_CLASSES.has(c))) return;
    if (/^h[1-6]$/.test(tag)) return heading(node, ctx);
    if (cls.includes('ltx_appendix')) return walkChildren(node, { ...ctx, appendix: true });
    if (cls.includes('ltx_abstract')) return walkChildren(node, { ...ctx, abstract: true });
    if (tag === 'p') return paragraph(node.children, ctx, node.attrs.id || node.parent?.attrs?.id);
    if (tag === 'table' && (cls.includes('ltx_equation') || cls.includes('ltx_equationgroup'))) return equations(node, ctx);
    if (tag === 'math') return equations(node, ctx);
    if (tag === 'table' && cls.includes('ltx_tabular')) {
      // Tabulars outside a table float are often layout: a grid of images, or just spacing.
      const images = findAll(node, (n) => (n.tag === 'img' && n.attrs.src) || (n.tag === 'object' && n.attrs.data));
      if (images.length) return push({ type: 'figure', images: images.map((n) => absolute(n.attrs.src || n.attrs.data)), anchor: node.attrs.id, ...flags(ctx) });
      const html = serializeTableNode(node);
      if (/<math/.test(html) || html.replace(/<[^>]+>/g, '').trim()) push({ type: 'table', html, anchor: node.attrs.id, ...flags(ctx) });
      return undefined;
    }
    if (tag === 'figure' || cls.includes('ltx_figure') || (cls.includes('ltx_table') && tag !== 'table') || cls.includes('ltx_float')) return figure(node, ctx);
    if (tag === 'ul' || tag === 'ol' || tag === 'dl') return list(node, ctx);
    if (cls.includes('ltx_listing') || tag === 'pre') {
      const lines = findAll(node, (n) => hasClass(n, 'ltx_listingline')).map((l) => textOf(l).replace(/\s+$/, ''));
      const text = (lines.length ? lines.join('\n') : textOf(node)).trim();
      if (text) push({ type: 'code', text, anchor: node.attrs.id, ...flags(ctx) });
      return undefined;
    }
    if (tag === 'img' && node.attrs.src) return push({ type: 'figure', images: [absolute(node.attrs.src)], ...flags(ctx) });
    return walkChildren(node, ctx);
  }

  function walkChildren(node, ctx) {
    // Runs of loose inline content between block elements become paragraphs of their own.
    let run = [];
    const flush = () => {
      if (run.some((n) => (n.tag === null ? n.text.trim() : true))) paragraph(run, ctx, node.attrs?.id);
      run = [];
    };
    for (const child of node.children) {
      if (child.tag === null || INLINE_TAGS.has(child.tag)) { run.push(child); continue; }
      flush();
      visit(child, ctx);
    }
    flush();
  }

  walkChildren(article, { appendix: false, abstract: false, item: null });
  return { title, blocks };
}
