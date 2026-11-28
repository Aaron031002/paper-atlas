// A small, forgiving HTML parser with no dependencies. Built for the HTML that
// LaTeXML produces for arXiv (well-formed, with inline MathML), and tolerant of
// pages saved from a browser. Not a general-purpose HTML5 parser.
//
// Node: { tag: string, attrs, children, parent } for elements ('#root' for the root),
//       { tag: null, text, parent } for text.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const SKIP_CONTENT = new Set(['script', 'style', 'noscript', 'template']);

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', times: '×', divide: '÷',
  minus: '−', plusmn: '±', middot: '·', bull: '•', deg: '°', copy: '©', reg: '®', trade: '™', sect: '§',
  para: '¶', le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', larr: '←', rarr: '→', harr: '↔',
  thinsp: ' ', ensp: ' ', emsp: ' ', zwnj: '‌', zwj: '‍', shy: '­',
};

export function decodeEntities(s) {
  if (!s || s.indexOf('&') === -1) return s;
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return whole; }
    }
    const named = NAMED[body] ?? NAMED[body.toLowerCase()];
    return named === undefined ? whole : named;
  });
}

function parseTag(text, start) {
  // text[start] === '<'. Returns { name, attrs, selfClosing, end } or null when it is not a tag.
  let i = start + 1;
  const nameMatch = /^[a-zA-Z][\w:.-]*/.exec(text.slice(i, i + 80));
  if (!nameMatch) return null;
  const name = nameMatch[0].toLowerCase();
  i += nameMatch[0].length;
  const attrs = {};
  let selfClosing = false;
  const n = text.length;
  while (i < n) {
    while (i < n && /\s/.test(text[i])) i += 1;
    if (text[i] === '>') { i += 1; break; }
    if (text[i] === '/' && text[i + 1] === '>') { selfClosing = true; i += 2; break; }
    if (text[i] === '/') { i += 1; continue; }
    const attrStart = i;
    while (i < n && !/[\s=>/]/.test(text[i])) i += 1;
    const key = text.slice(attrStart, i).toLowerCase();
    while (i < n && /\s/.test(text[i])) i += 1;
    let value = '';
    if (text[i] === '=') {
      i += 1;
      while (i < n && /\s/.test(text[i])) i += 1;
      const quote = text[i];
      if (quote === '"' || quote === "'") {
        const close = text.indexOf(quote, i + 1);
        value = text.slice(i + 1, close === -1 ? n : close);
        i = close === -1 ? n : close + 1;
      } else {
        const valueStart = i;
        while (i < n && !/[\s>]/.test(text[i])) i += 1;
        value = text.slice(valueStart, i);
      }
    }
    if (key) attrs[key] = decodeEntities(value);
    if (i === attrStart) i += 1; // never loop on a character we cannot consume
  }
  return { name, attrs, selfClosing, end: i };
}

export function parseHtml(text) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  let current = root;
  const n = text.length;
  let i = 0;

  const addText = (raw) => {
    if (!raw) return;
    current.children.push({ tag: null, text: decodeEntities(raw), parent: current });
  };

  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt === -1) { addText(text.slice(i)); break; }
    if (lt > i) addText(text.slice(i, lt));

    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      current.children.push({ tag: null, text: text.slice(lt + 9, end === -1 ? n : end), parent: current });
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (text[lt + 1] === '!' || text[lt + 1] === '?') {
      const end = text.indexOf('>', lt);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (text[lt + 1] === '/') {
      const end = text.indexOf('>', lt);
      const name = text.slice(lt + 2, end === -1 ? n : end).trim().toLowerCase();
      i = end === -1 ? n : end + 1;
      let node = current;
      while (node !== root && node.tag !== name) node = node.parent;
      if (node !== root) current = node.parent; // ignore a closing tag with no open element
      continue;
    }

    const tag = parseTag(text, lt);
    if (!tag) { addText('<'); i = lt + 1; continue; }
    i = tag.end;

    if (SKIP_CONTENT.has(tag.name)) {
      if (!tag.selfClosing) {
        const close = text.toLowerCase().indexOf(`</${tag.name}`, i);
        const end = close === -1 ? -1 : text.indexOf('>', close);
        i = end === -1 ? n : end + 1;
      }
      continue;
    }

    const node = { tag: tag.name, attrs: tag.attrs, children: [], parent: current };
    current.children.push(node);
    if (!tag.selfClosing && !VOID.has(tag.name)) current = node;
  }
  return root;
}

export function findAll(node, pred, out = []) {
  for (const child of node.children || []) {
    if (child.tag !== null && pred(child)) out.push(child);
    if (child.children) findAll(child, pred, out);
  }
  return out;
}

export function find(node, pred) {
  for (const child of node.children || []) {
    if (child.tag !== null && pred(child)) return child;
    if (child.children) {
      const hit = find(child, pred);
      if (hit) return hit;
    }
  }
  return null;
}

export function classesOf(node) {
  return (node.attrs?.class || '').split(/\s+/).filter(Boolean);
}

export function hasClass(node, cls) {
  return classesOf(node).includes(cls);
}

export function textOf(node) {
  if (node.tag === null) return node.text;
  let out = '';
  for (const child of node.children || []) out += textOf(child);
  return out;
}
