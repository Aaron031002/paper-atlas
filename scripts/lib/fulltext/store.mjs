// Where full texts and translations live: fulltext/<paper-id>/ at the repository
// root, which is git-ignored. Nothing here is ever read by `build`, so it can
// never reach the deployed site.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PATHS, readJson, writeJson } from '../store.mjs';
import { PLACEHOLDER_RE } from './extract.mjs';

const dirOf = (id) => {
  if (!ID_PATTERN.test(id)) throw new Error(`不合法的 paper id：「${id}」`);
  return path.join(PATHS.fulltext, id);
};

const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function hasSource(id) {
  return fs.existsSync(path.join(dirOf(id), 'source.json'));
}

export function loadSource(id) {
  const file = path.join(dirOf(id), 'source.json');
  if (!fs.existsSync(file)) throw new Error(`「${id}」還沒有匯入全文。先執行 node scripts/atlas.mjs fulltext import ${id}`);
  return readJson(file);
}

export function saveSource(id, source) {
  writeJson(path.join(dirOf(id), 'source.json'), source);
}

export function loadTranslations(id) {
  return readJson(path.join(dirOf(id), 'zh.json'), { format: 1, lang: 'zh-TW', entries: {} });
}

export function saveTranslations(id, data) {
  writeJson(path.join(dirOf(id), 'zh.json'), data);
}

export function listFulltexts() {
  if (!fs.existsSync(PATHS.fulltext)) return [];
  // Folders whose names are not paper ids (copied in by hand, say) are ignored.
  return fs.readdirSync(PATHS.fulltext)
    .filter((name) => ID_PATTERN.test(name) && fs.existsSync(path.join(PATHS.fulltext, name, 'source.json')))
    .sort();
}

// ---------- translation units ----------

export const unitKey = (text) => crypto.createHash('sha1').update(text).digest('hex');
export const placeholdersOf = (text) => [...String(text).matchAll(PLACEHOLDER_RE)].map((m) => m[1]).sort();

/** A unit with no words in it (only math, numbers, symbols) is shown as-is and never sent for translation. */
export const needsTranslation = (text) => /[A-Za-z]{2,}/.test(text.replace(PLACEHOLDER_RE, ''));

/** Every translatable piece of text, in reading order. The same text in two places shares one key. */
/** What a unit is, so a translator knows a heading from a caption from body text. */
function kindOf(block, field) {
  if (field === 'caption') return 'caption';
  if (block.type === 'heading') return block.level === 0 ? 'title' : 'heading';
  if (block.type === 'footnote') return 'footnote';
  if (block.type === 'paragraph' && block.list) return 'list-item';
  return 'paragraph';
}

/** Characters a translator is paid for: the text without its placeholders. */
export const charsOf = (text) => String(text).replace(PLACEHOLDER_RE, '').length;

export function unitsOf(source) {
  const units = [];
  let section = '';
  for (const block of source.blocks) {
    if (block.type === 'heading' && block.level >= 1) section = block.text;
    for (const field of ['text', 'caption']) {
      if (block.type === 'code' && field === 'text') continue;
      const text = block[field];
      if (typeof text !== 'string' || !text) continue;
      units.push({ key: unitKey(text), block: block.id, field, kind: kindOf(block, field), text, section, auto: !needsTranslation(text) });
    }
  }
  return units;
}

/** Translation progress counted over distinct texts that need translating. */
export function progressOf(source, translations) {
  const keys = new Set(unitsOf(source).filter((u) => !u.auto).map((u) => u.key));
  let done = 0;
  for (const key of keys) if (translations.entries[key]) done += 1;
  return { done, total: keys.size };
}
