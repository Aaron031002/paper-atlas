// Full-text operations used by the CLI and the MCP server: import a paper's
// full text, hand untranslated paragraphs to the agent, accept its
// translations, report progress, and assemble what the reading page shows.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, PATHS, readJson } from '../store.mjs';
import { getPaper } from '../library.mjs';
import { parseHtml } from '../html.mjs';
import { extractBlocks } from './extract.mjs';
import { classifyLicense, detectLicense } from './license.mjs';
import {
  hasSource, loadSource, saveSource, loadTranslations, saveTranslations, listFulltexts,
  unitsOf, progressOf, placeholdersOf, charsOf,
} from './store.mjs';

export { listFulltexts };

const USER_AGENT = 'paper-atlas/1.0 (personal reading; https://github.com/Aaron031002/paper-atlas)';

/** Translation settings for this machine, from config/local.json. */
export function translationSettings() {
  const local = readJson(PATHS.localConfig, {});
  return { engine: 'deepl', deepl: {}, openai: {}, ...(local.translation || {}) };
}

async function fetchText(url, fetchImpl) {
  const res = await fetchImpl(url, { redirect: 'follow', headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`${url} 回應 ${res.status}`);
  return { text: await res.text(), url: res.url || url };
}

/**
 * Import a library paper's full text from arXiv's HTML version (or a saved HTML file).
 * Translations already made for unchanged paragraphs are kept.
 */
export async function importFulltext(paperId, { html, url, license, fetchImpl = globalThis.fetch } = {}) {
  const paper = getPaper(paperId);
  const arxiv = paper.ids?.arxiv || null;
  if (url && !/^https?:\/\//i.test(url)) throw new Error(`--url 必須是 http 或 https 網址：${url}`);
  let text;
  let pageUrl;
  let kind;
  const tried = [];

  if (html) {
    if (!fs.existsSync(html)) throw new Error(`找不到檔案：${html}`);
    text = fs.readFileSync(html, 'utf8');
    pageUrl = url || (arxiv ? `https://arxiv.org/html/${arxiv}` : null);
    if (!pageUrl) throw new Error(`「${paperId}」沒有 arXiv ID，請用 --url 指定原文網址（用來載入圖片）。`);
    kind = 'file';
  } else {
    if (!arxiv && !url) {
      throw new Error(`「${paperId}」沒有 arXiv ID，無法自動取得全文。請在瀏覽器把論文的 HTML 頁面存下來（「網頁，僅限 HTML」），再用 --html <檔案> 匯入。`);
    }
    const candidates = url ? [url] : [`https://arxiv.org/html/${arxiv}`, `https://ar5iv.labs.arxiv.org/html/${arxiv}`];
    for (const candidate of candidates) {
      try {
        const got = await fetchText(candidate, fetchImpl);
        tried.push(`${candidate}（取得，但不是 LaTeXML HTML）`);
        if (got.text.includes('ltx_document')) {
          text = got.text;
          pageUrl = got.url;
          kind = candidate.includes('ar5iv') ? 'ar5iv' : 'arxiv-html';
          break;
        }
      } catch (error) {
        tried.push(`${candidate}（${error.cause?.code || error.message}）`);
      }
    }
    if (!text) {
      throw new Error(`取不到「${paperId}」的 HTML 全文。試過：${tried.join('；')}。可能是這台電腦連不到 arXiv，或這篇沒有 HTML 版。可以在瀏覽器把頁面存成 HTML（「網頁，僅限 HTML」），再用 --html <檔案> 匯入。`);
    }
  }
  if (!text.includes('ltx_document')) throw new Error('這不是 arXiv / LaTeXML 產生的 HTML 頁面，目前只支援這種格式。');

  // The license comes from arXiv itself. --license only fills in a license the
  // pages do not show (ar5iv pages, offline); it can never replace one.
  let licenseUrl = detectLicense(text);
  let licenseSource = licenseUrl ? 'page' : null;
  if (!licenseUrl && arxiv) {
    try { licenseUrl = detectLicense((await fetchText(`https://arxiv.org/abs/${arxiv}`, fetchImpl)).text); } catch { /* offline: stays unknown */ }
    if (licenseUrl) licenseSource = 'abs-page';
  }
  if (license) {
    if (licenseUrl) {
      const found = classifyLicense(licenseUrl);
      const given = classifyLicense(license);
      if (found.label !== given.label || found.class !== given.class) {
        throw new Error(`arXiv 上標示的授權是「${found.label}」，與 --license 指定的「${given.label}」不同。授權以 arXiv 的標示為準，請拿掉 --license 再匯入。`);
      }
    } else {
      licenseUrl = license;
      licenseSource = 'user';
    }
  }

  const { title, blocks } = extractBlocks(parseHtml(text), { pageUrl });
  if (blocks.filter((b) => b.type === 'paragraph').length < 3) {
    throw new Error('解析後幾乎沒有內文。這個頁面可能不完整（例如只存到摘要頁），請確認存的是 arxiv.org/html/<id> 的全文頁。');
  }

  const source = {
    format: 1,
    paper_id: paperId,
    title: title || paper.title,
    source: { kind, url: pageUrl, fetched_at: new Date().toISOString() },
    license: { ...classifyLicense(licenseUrl), source: licenseSource },
    blocks,
  };
  saveSource(paperId, source);
  return { ok: true, ...statusOf(paperId), file: path.relative(ROOT, path.join(PATHS.fulltext, paperId)) };
}

function statusOf(id) {
  const source = loadSource(id);
  const translations = loadTranslations(id);
  const units = unitsOf(source);
  const pendingKeys = new Set(units.filter((u) => !u.auto && !translations.entries[u.key]).map((u) => u.key));
  const counted = new Set();
  let pendingChars = 0;
  for (const u of units) {
    if (!pendingKeys.has(u.key) || counted.has(u.key)) continue;
    counted.add(u.key);
    pendingChars += charsOf(u.text);
  }
  const rejected = Object.keys(translations.rejected || {}).filter((k) => pendingKeys.has(k)).length;
  const kept = Object.values(translations.entries).filter((e) => e.keep).length;
  const engines = [...new Set(Object.values(translations.entries).map((e) => e.engine))];
  return {
    paper_id: id,
    title: source.title,
    license: source.license,
    source: source.source,
    blocks: source.blocks.length,
    progress: progressOf(source, translations),
    pending_chars: pendingChars,
    rejected,
    kept,
    engines,
    agent_allowed: source.license.class === 'open',
  };
}

/** Progress for one paper, or for every imported paper. */
export function fulltextStatus(id) {
  if (id) return statusOf(id);
  // A broken folder is reported on its own line instead of failing the whole list.
  return listFulltexts().map((paperId) => {
    try { return statusOf(paperId); } catch (error) { return { paper_id: paperId, error: error.message }; }
  });
}

/** What each ⟦n⟧ in a unit stands for, so the translator can place it. */
function placeholderHints(block, text) {
  const hints = {};
  const short = (value) => {
    const one = String(value || '').replace(/\s+/g, ' ').trim();
    return one.length > 60 ? `${one.slice(0, 57)}…` : one;
  };
  for (const n of placeholdersOf(text)) {
    const item = block?.inline?.[n];
    if (!item) continue;
    hints[`⟦${n}⟧`] = item.type === 'math' ? `math: ${short(item.tex)}`
      : item.type === 'cite' ? `cite: ${short(item.text)}`
      : item.type === 'code' ? `code: ${short(item.text)}`
      : 'note: footnote marker';
  }
  return Object.keys(hints).length ? hints : undefined;
}

/**
 * Untranslated units in reading order, each text once.
 * forAgent: refuse papers whose license does not allow the agent to translate them.
 * skipRejected: leave out units a translation tool already refused (so they are not paid for twice).
 */
export function pendingUnits(id, { limit = 20, forAgent = true, skipRejected = false } = {}) {
  const source = loadSource(id);
  if (forAgent && source.license.class !== 'open') {
    throw new Error(`「${id}」的授權是「${source.license.label}」，不能由 agent 翻譯。請改用使用者設定的翻譯工具：node scripts/atlas.mjs fulltext translate ${id}（DeepL 或本機模型）。`);
  }
  const translations = loadTranslations(id);
  const blocks = new Map(source.blocks.map((b) => [b.id, b]));
  const seen = new Set();
  const pending = [];
  const all = unitsOf(source);
  let remaining = 0;
  let firstPending = -1;
  all.forEach((unit, i) => {
    if (unit.auto || translations.entries[unit.key] || seen.has(unit.key)) return;
    seen.add(unit.key);
    remaining += 1;
    if (skipRejected && translations.rejected?.[unit.key]) return;
    if (firstPending === -1) firstPending = i;
    const block = blocks.get(unit.block);
    pending.push({
      key: unit.key,
      kind: unit.kind,
      ...(unit.kind === 'caption' && block?.label ? { label: block.label } : {}),
      section: unit.section,
      text: unit.text,
      ...(placeholderHints(block, unit.text) ? { placeholders: placeholderHints(block, unit.text) } : {}),
    });
  });
  // The translated paragraphs just before this batch, so a resumed translation keeps the same wording.
  const previous = [];
  for (let i = firstPending - 1; i >= 0 && previous.length < 4; i -= 1) {
    const unit = all[i];
    if (unit.auto || unit.kind === 'heading' || unit.kind === 'title') continue;
    const entry = translations.entries[unit.key];
    if (entry && !entry.keep) previous.unshift({ kind: unit.kind, text: unit.text, zh: entry.text });
  }
  return {
    paper_id: id,
    title: source.title,
    license: source.license,
    progress: progressOf(source, translations),
    remaining,
    glossary: translations.glossary || {},
    previous,
    units: pending.slice(0, limit),
  };
}

/** Why a translation cannot be accepted for `sourceText`, or null if it can. */
export function rejectReason(sourceText, translated) {
  if (typeof translated !== 'string' || !translated.trim()) return '譯文是空的';
  const want = placeholdersOf(sourceText);
  const got = placeholdersOf(translated);
  if (want.join(',') !== got.join(',')) {
    return `佔位符不一致：原文有 ${want.map((n) => `⟦${n}⟧`).join('') || '（無）'}，譯文有 ${got.map((n) => `⟦${n}⟧`).join('') || '（無）'}`;
  }
  if (translated.trim() === sourceText.trim() && sourceText.length > 60) return '譯文和原文完全相同，看起來沒有翻譯';
  return null;
}

/**
 * Save translations. Each item is { key, text } or { key, keep: true } (show the
 * original unchanged). Items that fail the checks are returned in `rejected` and
 * not saved; the rest are saved even if some fail.
 */
export function saveUnitTranslations(id, items, { engine, model, remember = false } = {}) {
  const source = loadSource(id);
  const byKey = new Map(unitsOf(source).map((u) => [u.key, u]));
  const translations = loadTranslations(id);
  const rejected = [];
  let saved = 0;
  for (const item of items) {
    const unit = byKey.get(item?.key);
    if (!unit) { rejected.push({ key: item?.key, reason: '找不到這個 key（可能論文已重新匯入）' }); continue; }
    if (item.keep === true) {
      translations.entries[unit.key] = { text: unit.text, keep: true, engine, at: new Date().toISOString() };
    } else {
      const text = typeof item.text === 'string' ? item.text.replace(/\s*\n+\s*/g, ' ').trim() : item.text;
      const reason = rejectReason(unit.text, text);
      if (reason) { rejected.push({ key: item.key, reason }); continue; }
      translations.entries[unit.key] = { text, engine, ...(model ? { model } : {}), at: new Date().toISOString() };
    }
    if (translations.rejected) delete translations.rejected[unit.key];
    saved += 1;
  }
  if (remember) addRejections(translations, rejected.filter((r) => byKey.has(r.key)), engine);
  if (saved || (remember && rejected.length)) saveTranslations(id, translations);
  return { saved, rejected, progress: progressOf(source, translations) };
}

function addRejections(translations, rejected, engine) {
  if (!rejected.length) return;
  translations.rejected ||= {};
  for (const r of rejected) translations.rejected[r.key] = { engine, reason: r.reason, at: new Date().toISOString() };
}

/** Remember paragraphs a translation tool refused, so later runs skip them unless asked to retry. */
export function rememberRejected(id, rejected, engine) {
  const translations = loadTranslations(id);
  addRejections(translations, rejected, engine);
  saveTranslations(id, translations);
}

/**
 * Translations written by the agent. Only for open-license papers.
 * `input` is an array of items, or { items, glossary } where glossary maps
 * English terms to the Chinese chosen for them, kept for later batches.
 */
export function applyAgentTranslations(id, input) {
  const source = loadSource(id);
  if (source.license.class !== 'open') {
    throw new Error(`「${id}」的授權是「${source.license.label}」，不接受 agent 的翻譯。請改用 node scripts/atlas.mjs fulltext translate ${id}。`);
  }
  const items = Array.isArray(input) ? input : input?.items;
  const glossary = Array.isArray(input) ? undefined : input?.glossary;
  if (!Array.isArray(items)) throw new Error('譯文必須是陣列 [{ "key": "...", "text": "..." }]，或 { "items": [...], "glossary": { "英文術語": "中文" } }');
  if (glossary !== undefined) {
    const valid = glossary && typeof glossary === 'object' && !Array.isArray(glossary)
      && Object.entries(glossary).every(([k, v]) => k.trim() && typeof v === 'string' && v.trim());
    if (!valid) throw new Error('glossary 必須是 { "英文術語": "中文譯名" } 的物件');
    const translations = loadTranslations(id);
    translations.glossary = { ...(translations.glossary || {}), ...glossary };
    saveTranslations(id, translations);
  }
  return saveUnitTranslations(id, items, { engine: 'agent' });
}

/** Everything the reading page needs: blocks with their translations attached. */
export function readerData(id) {
  const source = loadSource(id);
  const translations = loadTranslations(id);
  const lookup = (text) => {
    if (!text) return undefined;
    const units = unitsOf({ blocks: [{ id: 'x', type: 'paragraph', text }] });
    if (units[0].auto) return text;
    return translations.entries[units[0].key]?.text;
  };
  const blocks = source.blocks.map((block) => {
    const zh = {};
    if (block.type !== 'code' && block.text) zh.text = lookup(block.text);
    if (block.caption) zh.caption = lookup(block.caption);
    return Object.values(zh).some((v) => v !== undefined) ? { ...block, zh } : block;
  });
  const engines = [...new Set(Object.values(translations.entries).map((e) => (e.model ? `${e.engine}（${e.model}）` : e.engine)))];
  return {
    paper_id: id,
    title: source.title,
    source: source.source,
    license: source.license,
    progress: progressOf(source, translations),
    engines,
    blocks,
  };
}

export function hasFulltext(id) {
  try { return hasSource(id); } catch { return false; }
}
