// Translation engines the user sets up on their own machine: DeepL, or any
// OpenAI-compatible chat endpoint (Ollama, LM Studio, a hosted API). These are
// the only way to translate papers whose license does not allow the agent to.
// Keys come from environment variables only and are never written to a file.
import { pendingUnits, saveUnitTranslations, rememberRejected, translationSettings } from './index.mjs';
import { PLACEHOLDER_RE } from './extract.mjs';
import { charsOf } from './store.mjs';

const MAX_BATCH_TEXTS = 50;
const MAX_BATCH_BYTES = 60 * 1024; // well under DeepL's 128 KiB request limit
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504, 529]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The rules here mirror prompts/fulltext-translate.md, shortened for a model that sees one paragraph at a time.
export const ENGINE_SYSTEM_PROMPT = `你是學術論文的翻譯。把使用者給的一段英文論文內容翻成繁體中文（台灣用語）。
規則：
1. 完整、忠實地翻譯，不要摘要、不要省略、不要加入原文沒有的內容。
2. ⟦1⟧、⟦2⟧ 這類符號代表數學式或引用，必須原樣保留在譯文中對應的位置，數量與編號都不能變。
3. 模型、方法、資料集與程式名稱保留英文（例如 Transformer、BERT、GSM8K）。常見術語用台灣慣用譯法，第一次出現時可在括號附上英文。
4. 數字、單位與符號照原文。
5. 論文拿來當例子或研究對象的句子與詞（例如測試句、其他語言的例詞）保留原文。
6. 只輸出譯文本身，不要加說明、引號或標題。`;

const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlUnescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Placeholders become empty <x i="n"/> tags, which DeepL keeps in place and does not translate. */
export const toDeeplXml = (text) => xmlEscape(text).replace(PLACEHOLDER_RE, (_, n) => `<x i="${n}"/>`);
export const fromDeeplXml = (text) => xmlUnescape(
  text.replace(/<x\s+i="(\d+)"\s*\/>/g, '⟦$1⟧').replace(/<x\s+i="(\d+)"\s*>\s*<\/x>/g, '⟦$1⟧'),
);

/** Strip what chat models like to wrap around an answer. */
export function cleanModelOutput(text) {
  let out = String(text || '').trim();
  out = out.replace(/^```[a-z]*\s*\n?([\s\S]*?)\n?```$/i, '$1').trim();
  out = out.replace(/^<think>[\s\S]*?<\/think>\s*/i, '').trim();
  out = out.replace(/^(譯文|翻譯|中文翻譯)\s*[:：]\s*/, '').trim();
  const pairs = [['「', '」'], ['"', '"'], ['“', '”'], ["'", "'"]];
  for (const [open, close] of pairs) {
    if (out.startsWith(open) && out.endsWith(close) && out.length > 2) out = out.slice(open.length, -close.length).trim();
  }
  return out;
}

function batches(units) {
  const out = [];
  let current = [];
  let bytes = 0;
  for (const unit of units) {
    const size = Buffer.byteLength(toDeeplXml(unit.text)) + 16;
    if (current.length && (current.length >= MAX_BATCH_TEXTS || bytes + size > MAX_BATCH_BYTES)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(unit);
    bytes += size;
  }
  if (current.length) out.push(current);
  return out;
}

async function postJson(fetchImpl, url, headers, body, { retries = 3, wait = sleep } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    let res;
    try {
      res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    } catch (error) {
      if (attempt < retries) { await wait(1000 * 2 ** attempt); continue; }
      return { error: `連不到 ${new URL(url).host}（${error.cause?.code || error.message}）` };
    }
    if (res.ok) return { data: await res.json() };
    if (RETRY_STATUSES.has(res.status) && attempt < retries) { await wait(1000 * 2 ** attempt); continue; }
    return { status: res.status, error: (await res.text().catch(() => '')).slice(0, 300) };
  }
}

function deeplEndpoint(key, settings) {
  if (settings.deepl?.endpoint) return settings.deepl.endpoint.replace(/\/$/, '');
  return key.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
}

async function deeplUsage(key, settings, fetchImpl) {
  try {
    const res = await fetchImpl(`${deeplEndpoint(key, settings)}/v2/usage`, { headers: { Authorization: `DeepL-Auth-Key ${key}` } });
    if (!res.ok) return null;
    const data = await res.json();
    return { used: data.character_count, limit: data.character_limit };
  } catch { return null; }
}

/** Whether a DeepL 400 is about the text sent (one paragraph) rather than the request settings. */
function blamesInput(message) {
  const m = String(message || '');
  if (/formality|target_lang|source_lang|glossary|auth|model_type|split_sentences/i.test(m)) return false;
  return /tag|pars|xml|\btext\b|'text'/i.test(m);
}

async function translateDeepl(id, units, { settings, env, fetchImpl, wait }) {
  const key = env.DEEPL_API_KEY;
  if (!key) {
    throw new Error('沒有設定 DEEPL_API_KEY 環境變數。到 https://www.deepl.com/pro-api 申請金鑰（免費方案即可），在執行指令前設定，例如 macOS / Linux：export DEEPL_API_KEY=你的金鑰；Windows PowerShell：$env:DEEPL_API_KEY="你的金鑰"。');
  }
  const url = `${deeplEndpoint(key, settings)}/v2/translate`;
  const result = { engine: 'deepl', translated: 0, rejected: [], stopped: null };

  // Returns false when the run has to stop.
  const send = async (batch) => {
    const body = {
      text: batch.map((u) => toDeeplXml(u.text)),
      source_lang: 'EN',
      target_lang: 'ZH-HANT',
      tag_handling: 'xml',
      tag_handling_version: 'v2',
      ignore_tags: ['x'],
      ...(settings.deepl?.formality ? { formality: settings.deepl.formality } : {}),
    };
    const { data, status, error } = await postJson(fetchImpl, url, { Authorization: `DeepL-Auth-Key ${key}` }, body, { wait });
    if (!data && status === 400 && blamesInput(error)) {
      // DeepL refused something in this batch's text. Split it until the paragraph at
      // fault is found, so one odd paragraph does not block the whole paper.
      if (batch.length > 1) {
        const half = Math.ceil(batch.length / 2);
        return (await send(batch.slice(0, half))) && send(batch.slice(half));
      }
      const refused = [{ key: batch[0].key, reason: `DeepL 無法處理這段（HTTP 400）：${error}` }];
      rememberRejected(id, refused, 'deepl');
      result.rejected.push(...refused);
      return true;
    }
    if (!data) {
      result.stopped = status === 456 ? 'DeepL 的額度用完了（HTTP 456）。已翻好的段落都已存下，額度恢復後再執行一次會從中斷處繼續。'
        : status === 403 ? 'DeepL 拒絕了金鑰（HTTP 403）。請確認 DEEPL_API_KEY 是否正確，免費金鑰結尾是 :fx。'
        : `DeepL 回應錯誤${status ? `（HTTP ${status}）` : ''}：${error}。已翻好的段落都已存下。`;
      return false;
    }
    const items = batch.map((u, i) => ({ key: u.key, text: fromDeeplXml(data.translations?.[i]?.text || '') }));
    const saved = saveUnitTranslations(id, items, { engine: 'deepl', remember: true });
    result.translated += saved.saved;
    result.rejected.push(...saved.rejected);
    return true;
  };

  for (const batch of batches(units)) {
    if (!(await send(batch))) break;
  }
  return result;
}

async function translateOpenAI(id, units, { settings, env, fetchImpl, title, wait }) {
  const base = (settings.openai?.base_url || 'http://localhost:11434/v1').replace(/\/$/, '');
  const model = settings.openai?.model;
  if (!model) {
    throw new Error('請在 config/local.json 設定 translation.openai.model，例如 Ollama 的模型名稱：{ "translation": { "engine": "openai", "openai": { "base_url": "http://localhost:11434/v1", "model": "qwen2.5:14b" } } }');
  }
  const headers = env.OPENAI_API_KEY ? { Authorization: `Bearer ${env.OPENAI_API_KEY}` } : {};
  const result = { engine: 'openai', model, translated: 0, rejected: [], stopped: null };
  for (const unit of units) {
    const ask = async (extra = '') => postJson(fetchImpl, `${base}/chat/completions`, headers, {
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: `${ENGINE_SYSTEM_PROMPT}\n論文：${title}${unit.section ? `\n目前章節：${unit.section}` : ''}${extra}` },
        { role: 'user', content: unit.text },
      ],
    }, { retries: 2, wait });
    let reply = await ask();
    if (!reply.data) {
      result.stopped = `翻譯端點回應錯誤${reply.status ? `（HTTP ${reply.status}）` : ''}：${reply.error}。已翻好的段落都已存下。`;
      break;
    }
    const answer = (r) => [{ key: unit.key, text: cleanModelOutput(r.data.choices?.[0]?.message?.content) }];
    let saved = saveUnitTranslations(id, answer(reply), { engine: 'openai', model });
    if (saved.rejected.length && /佔位符/.test(saved.rejected[0].reason)) {
      // One retry with the problem spelled out; small local models often drop a placeholder.
      reply = await ask(`\n上一次的譯文${saved.rejected[0].reason}。這次務必保留全部的 ⟦n⟧。`);
      if (reply.data) saved = saveUnitTranslations(id, answer(reply), { engine: 'openai', model, remember: true });
      else rememberRejected(id, saved.rejected, 'openai');
    } else if (saved.rejected.length) {
      rememberRejected(id, saved.rejected, 'openai');
    }
    result.translated += saved.saved;
    result.rejected.push(...saved.rejected);
  }
  return result;
}

/**
 * Translate a paper's untranslated paragraphs with the configured engine. Works for
 * any license: this is the user's own tool, used for their own reading.
 * Progress is saved as it goes, so an interrupted run resumes where it stopped.
 */
export async function translateWithEngine(id, {
  engine, limit, dryRun = false, retryRejected = false,
  fetchImpl = globalThis.fetch, env = process.env, settings = translationSettings(), wait = sleep,
} = {}) {
  const chosen = engine || settings.engine || 'deepl';
  if (!['deepl', 'openai'].includes(chosen)) throw new Error(`不支援的翻譯工具「${chosen}」，可用：deepl、openai（OpenAI 相容端點，例如 Ollama）。`);
  // Paragraphs a tool already refused are skipped unless asked: sending them again usually fails again, and costs again.
  const pending = pendingUnits(id, { limit: Number.isFinite(limit) ? limit : Infinity, forAgent: false, skipRejected: !retryRejected });
  const units = pending.units;
  const chars = units.reduce((sum, u) => sum + charsOf(u.text), 0);
  const skipped = retryRejected ? 0 : pending.remaining - pendingUnits(id, { limit: Infinity, forAgent: false, skipRejected: true }).units.length;
  if (dryRun || !units.length) {
    const usage = chosen === 'deepl' && env.DEEPL_API_KEY && units.length ? await deeplUsage(env.DEEPL_API_KEY, settings, fetchImpl) : null;
    return { engine: chosen, dry_run: dryRun, units: units.length, remaining: pending.remaining, skipped_rejected: skipped, chars, deepl_usage: usage };
  }
  const run = chosen === 'deepl' ? translateDeepl : translateOpenAI;
  const result = await run(id, units, { settings, env, fetchImpl, title: pending.title, wait });
  return { ...result, units: units.length, chars, skipped_rejected: skipped, remaining_after: pendingUnits(id, { limit: 0, forAgent: false }).remaining };
}
