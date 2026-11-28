import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Full texts go to a throwaway folder, never the repository's fulltext/.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-fulltext-'));
const scratch = [tmp];
const scratchDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); scratch.push(d); return d; };
after(() => { for (const d of scratch) fs.rmSync(d, { recursive: true, force: true }); });
process.env.ATLAS_FULLTEXT_DIR = path.join(tmp, 'fulltext');
const here = path.dirname(fileURLToPath(import.meta.url));
const MINI = path.join(here, 'fixtures', 'latexml-mini.html');
const CC_BY = 'https://creativecommons.org/licenses/by/4.0/';
const NONEXCLUSIVE = 'http://arxiv.org/licenses/nonexclusive-distrib/1.0/';
const OPEN_ID = 'yao2022-react';
const RESTRICTED_ID = 'devlin2018-bert';

let ft;
let engines;
let license;
before(async () => {
  ft = await import('../scripts/lib/fulltext/index.mjs');
  engines = await import('../scripts/lib/fulltext/engines.mjs');
  license = await import('../scripts/lib/fulltext/license.mjs');
});

const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, url: '', json: async () => body, text: async () => JSON.stringify(body) });
const noNetwork = async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }); };

test('license classes', () => {
  const c = license.classifyLicense;
  assert.equal(c(CC_BY).class, 'open');
  assert.equal(c('http://creativecommons.org/licenses/by-nc-nd/4.0/').class, 'open');
  assert.equal(c('https://creativecommons.org/publicdomain/zero/1.0/').label, 'CC0');
  assert.equal(c(NONEXCLUSIVE).class, 'restricted');
  assert.equal(c(null).class, 'restricted');
  assert.equal(c(CC_BY).label, 'CC BY 4.0');
});

test('license detection reads the page header, not the paper body', () => {
  const d = license.detectLicense;
  assert.equal(d(`<div class="full-text"><a href="${CC_BY}" title="Rights to this article">view license</a></div>`), CC_BY);
  assert.equal(d('<div>License: arXiv.org perpetual non-exclusive license</div><article class="ltx_document">x</article>'), NONEXCLUSIVE);
  assert.equal(d(`<div>License: <a href="${CC_BY}">CC BY 4.0</a></div><article>x</article>`), CC_BY);
  assert.equal(d(`<header>no license here</header><article><a href="${CC_BY}">data license</a></article>`), null);
});

test('only real Creative Commons and arXiv addresses count', () => {
  const c = license.classifyLicense;
  assert.equal(c('https://evil.example/creativecommons.org/licenses/by/4.0/').class, 'restricted');
  assert.equal(c('https://creativecommons.org.evil.example/licenses/by/4.0/').class, 'restricted');
  assert.equal(c('not a url').class, 'restricted');
  assert.equal(c('https://www.creativecommons.org/licenses/by-sa/4.0/').label, 'CC BY-SA 4.0');
  assert.equal(c('https://evil.example/arxiv.org/licenses/nonexclusive-distrib/1.0/').label, '其他授權');
});

test('license written as text keeps its exact variant', () => {
  const d = license.detectLicense;
  const page = (line) => `<div>License: ${line}</div><article class="ltx_document">x</article>`;
  assert.equal(d(page('CC BY-NC-SA 4.0')), 'https://creativecommons.org/licenses/by-nc-sa/4.0/');
  assert.equal(d(page('CC BY-NC-ND 3.0')), 'https://creativecommons.org/licenses/by-nc-nd/3.0/');
  assert.equal(d(page('CC BY 4.0')), 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(d(page('CC Zero')), 'https://creativecommons.org/publicdomain/zero/1.0/');
});

test('a license link inside the paper body cannot override the header', () => {
  const html = `<div>License: arXiv.org perpetual non-exclusive license</div><article class="ltx_document"><a href="${CC_BY}">view license</a><div class="abs-license"><a href="${CC_BY}">x</a></div></article>`;
  assert.equal(license.detectLicense(html), NONEXCLUSIVE);
});

test('--license fills in a missing license but cannot replace a detected one', async () => {
  const withHeader = path.join(scratchDir('atlas-lic-'), 'page.html');
  fs.writeFileSync(withHeader, fs.readFileSync(MINI, 'utf8').replace('<article', '<div>License: arXiv.org perpetual non-exclusive license</div><article'));
  await assert.rejects(
    () => ft.importFulltext('karpukhin2020-dpr', { html: withHeader, license: CC_BY, fetchImpl: noNetwork }),
    /arXiv 預設授權/,
  );
  assert.equal(fs.existsSync(path.join(process.env.ATLAS_FULLTEXT_DIR, 'karpukhin2020-dpr')), false);
  const same = await ft.importFulltext('karpukhin2020-dpr', { html: withHeader, license: NONEXCLUSIVE, fetchImpl: noNetwork });
  assert.equal(same.license.source, 'page');
  const filled = await ft.importFulltext('lewis2020-rag', { html: MINI, license: CC_BY, fetchImpl: noNetwork });
  assert.equal(filled.license.class, 'open');
  assert.equal(filled.license.source, 'user');
});

test('import from a saved HTML file', async () => {
  const result = await ft.importFulltext(OPEN_ID, { html: MINI, license: CC_BY, fetchImpl: noNetwork });
  assert.equal(result.ok, true);
  assert.equal(result.license.class, 'open');
  assert.ok(result.progress.total > 5);
  assert.equal(result.progress.done, 0);
  const source = JSON.parse(fs.readFileSync(path.join(process.env.ATLAS_FULLTEXT_DIR, OPEN_ID, 'source.json'), 'utf8'));
  assert.equal(source.source.url, 'https://arxiv.org/html/2210.03629');
  assert.equal(source.source.kind, 'file');
});

test('import fails clearly when arXiv cannot be reached, and writes nothing', async () => {
  await assert.rejects(() => ft.importFulltext('hu2021-lora', { fetchImpl: noNetwork }), /--html/);
  assert.equal(fs.existsSync(path.join(process.env.ATLAS_FULLTEXT_DIR, 'hu2021-lora')), false);
  await assert.rejects(() => ft.importFulltext('not-a-paper', { html: MINI }), /沒有 id/);
});

test('import without a license anywhere treats the paper as restricted', async () => {
  const result = await ft.importFulltext(RESTRICTED_ID, { html: MINI, fetchImpl: noNetwork });
  assert.equal(result.license.class, 'restricted');
  assert.equal(result.agent_allowed, false);
});

test('the agent may not translate restricted papers', () => {
  assert.throws(() => ft.pendingUnits(RESTRICTED_ID), /fulltext translate/);
  assert.throws(() => ft.applyAgentTranslations(RESTRICTED_ID, []), /fulltext translate/);
});

test('agent translations are checked before they are saved', () => {
  const { units } = ft.pendingUnits(OPEN_ID, { limit: 100 });
  const withMath = units.find((u) => u.text.startsWith('Widgets matter'));
  const plain = units.find((u) => u.text === 'Small widgets win.');
  const result = ft.applyAgentTranslations(OPEN_ID, [
    { key: withMath.key, text: '小工具很重要⟦1⟧。小工具的重量是⟦2⟧。' }, // drops ⟦3⟧ and ⟦4⟧
    { key: plain.key, text: '   ' },
    { key: 'nope', text: '隨便' },
  ]);
  assert.equal(result.saved, 0);
  assert.equal(result.rejected.length, 3);
  assert.match(result.rejected[0].reason, /佔位符不一致/);
  const ok = ft.applyAgentTranslations(OPEN_ID, [{ key: plain.key, text: '小型小工具勝出。' }]);
  assert.equal(ok.saved, 1);
  assert.equal(ok.progress.done, 1);
  assert.ok(!ft.pendingUnits(OPEN_ID, { limit: 100 }).units.some((u) => u.key === plain.key));
});

test('text with no words is shown as-is and never sent for translation', () => {
  const data = ft.readerData(OPEN_ID);
  const pending = ft.pendingUnits(OPEN_ID, { limit: 1000 }).units;
  assert.ok(pending.every((u) => /[A-Za-z]{2,}/.test(u.text.replace(/⟦\d+⟧/g, ''))));
  const translated = data.blocks.find((b) => b.text === 'Small widgets win.');
  assert.equal(translated.zh.text, '小型小工具勝出。');
});

test('re-importing a revised paper keeps translations of unchanged paragraphs', async () => {
  const revised = path.join(tmp, 'revised.html');
  fs.writeFileSync(revised, fs.readFileSync(MINI, 'utf8').replace('Large widgets also exist.', 'Large widgets also exist, and they are heavy.'));
  const before = ft.pendingUnits(OPEN_ID, { limit: 1000 }).remaining;
  await ft.importFulltext(OPEN_ID, { html: revised, license: CC_BY, fetchImpl: noNetwork });
  const after = ft.pendingUnits(OPEN_ID, { limit: 1000 });
  assert.equal(after.remaining, before);
  assert.ok(after.units.some((u) => u.text.includes('they are heavy')));
  assert.ok(!after.units.some((u) => u.text === 'Small widgets win.'));
});

test('DeepL: placeholders travel as <x/> tags; quota exhaustion keeps finished work', async () => {
  const requests = [];
  let calls = 0;
  const fakeDeepl = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    calls += 1;
    if (calls > 1) return jsonResponse(456, { message: 'Quota exceeded' });
    const body = JSON.parse(init.body);
    return jsonResponse(200, { translations: body.text.map((t) => ({ text: `譯：${t}` })) });
  };
  const settings = { engine: 'deepl', deepl: {} };
  const env = { DEEPL_API_KEY: 'abc:fx' };
  const units = ft.pendingUnits(RESTRICTED_ID, { limit: 1000, forAgent: false }).units;
  const result = await engines.translateWithEngine(RESTRICTED_ID, { engine: 'deepl', limit: 2, fetchImpl: fakeDeepl, settings, env });
  assert.equal(result.translated, 2);
  const [first] = requests;
  assert.equal(first.url, 'https://api-free.deepl.com/v2/translate');
  assert.equal(first.auth, 'DeepL-Auth-Key abc:fx');
  assert.equal(first.body.target_lang, 'ZH-HANT');
  assert.equal(first.body.tag_handling, 'xml');
  assert.deepEqual(first.body.ignore_tags, ['x']);
  const withMath = units.find((u) => u.text.includes('⟦'));
  assert.ok(engines.toDeeplXml(withMath.text).includes('<x i="1"/>'));
  assert.equal(engines.fromDeeplXml('a <x i="2"/> &amp; <x i="3"></x>'), 'a ⟦2⟧ & ⟦3⟧');

  const stopped = await engines.translateWithEngine(RESTRICTED_ID, { engine: 'deepl', fetchImpl: fakeDeepl, settings, env });
  assert.match(stopped.stopped, /額度/);
  assert.equal(ft.fulltextStatus(RESTRICTED_ID).progress.done, 2);
});

test('OpenAI-compatible endpoint: one paragraph per request, wrappers stripped, one retry on a dropped placeholder', async () => {
  const id = 'hu2021-lora';
  await ft.importFulltext(id, { html: MINI, license: NONEXCLUSIVE, fetchImpl: noNetwork });
  const seen = [];
  const fakeChat = async (url, init) => {
    const body = JSON.parse(init.body);
    const text = body.messages[1].content;
    seen.push({ url, model: body.model, retry: /上一次/.test(body.messages[0].content) });
    if (text.includes('⟦') && !/上一次/.test(body.messages[0].content)) return jsonResponse(200, { choices: [{ message: { content: '少了佔位符' } }] });
    const kept = (text.match(/⟦\d+⟧/g) || []).join('');
    return jsonResponse(200, { choices: [{ message: { content: `\`\`\`\n「中文${kept}」\n\`\`\`` } }] });
  };
  const settings = { engine: 'openai', openai: { base_url: 'http://localhost:11434/v1/', model: 'test-model' } };
  const result = await engines.translateWithEngine(id, { limit: 3, fetchImpl: fakeChat, settings, env: {} });
  assert.equal(result.translated, 3);
  assert.equal(seen[0].url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(seen[0].model, 'test-model');
  assert.ok(seen.some((s) => s.retry));
  const saved = Object.values(JSON.parse(fs.readFileSync(path.join(process.env.ATLAS_FULLTEXT_DIR, id, 'zh.json'), 'utf8')).entries);
  assert.ok(saved.every((e) => e.text.startsWith('中文') && e.engine === 'openai' && e.model === 'test-model'));
});

test('an engine without its key or model explains how to set it up', async () => {
  await assert.rejects(() => engines.translateWithEngine(RESTRICTED_ID, { engine: 'deepl', env: {}, settings: {} }), /DEEPL_API_KEY/);
  await assert.rejects(() => engines.translateWithEngine(RESTRICTED_ID, { engine: 'openai', env: {}, settings: { openai: {} } }), /translation\.openai\.model/);
});

test('private data tracked by git is reported', async () => {
  const { privateDataLeaks } = await import('../scripts/lib/validate.mjs');
  const { execFileSync } = await import('node:child_process');
  const repo = scratchDir('atlas-git-');
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q');
  assert.deepEqual(privateDataLeaks(repo, {}), []);
  fs.mkdirSync(path.join(repo, 'fulltext', 'x'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'fulltext', 'x', 'zh.json'), '{}');
  git('add', '-f', 'fulltext');
  assert.match(privateDataLeaks(repo, {})[0], /fulltext\/x\/zh\.json/);
  fs.mkdirSync(path.join(repo, 'site', 'local'), { recursive: true });
  assert.equal(privateDataLeaks(repo, {}).length, 2);
});

test('a deploy build fails when private folders are in the checkout, even without .git', async () => {
  const { privateDataLeaks } = await import('../scripts/lib/validate.mjs');
  const dir = scratchDir('atlas-deploy-');
  fs.mkdirSync(path.join(dir, 'fulltext', 'x'), { recursive: true });
  // On a personal computer the folder is expected to exist.
  assert.deepEqual(privateDataLeaks(dir, {}), []);
  // Vercel and GitHub Actions only ever see committed files, so the folder means it was committed.
  assert.match(privateDataLeaks(dir, { VERCEL: '1' })[0], /fulltext\//);
  assert.match(privateDataLeaks(dir, { GITHUB_ACTIONS: 'true' })[0], /fulltext\//);
  // A generic CI flag is not enough: some agent sandboxes set it on the user's own machine.
  assert.deepEqual(privateDataLeaks(dir, { CI: 'true' }), []);
});

test('a resumed batch comes with the translated paragraphs just before it', () => {
  const batch = ft.pendingUnits(OPEN_ID, { limit: 3 });
  assert.ok(Array.isArray(batch.previous));
  for (const p of batch.previous) assert.ok(p.text && p.zh);
});

// ---------- what the translator is told about each paragraph ----------

const UNITS_ID = 'vaswani2017-attention';

test('each pending unit says what it is and what its placeholders stand for', async () => {
  await ft.importFulltext(UNITS_ID, { html: MINI, license: CC_BY, fetchImpl: noNetwork });
  const { units } = ft.pendingUnits(UNITS_ID, { limit: 100 });
  const byText = (start) => units.find((u) => u.text.startsWith(start));
  assert.equal(byText('A Tiny Paper').kind, 'title');
  assert.equal(byText('Introduction').kind, 'heading');
  assert.equal(byText('First, widgets').kind, 'list-item');
  assert.equal(byText('Widgets are made up').kind, 'footnote');
  const caption = byText('A widget with');
  assert.equal(caption.kind, 'caption');
  assert.equal(caption.label, 'Figure 1');
  assert.equal(byText('Small widgets win').kind, 'paragraph');
  const intro = byText('Widgets matter');
  assert.deepEqual(Object.keys(intro.placeholders).sort(), ['⟦1⟧', '⟦2⟧', '⟦3⟧', '⟦4⟧']);
  for (const hint of Object.values(intro.placeholders)) assert.match(hint, /^(math|cite|code|note)\b/);
  assert.equal(byText('Introduction').placeholders, undefined);
});

test('a glossary sent with translations comes back with every later batch', () => {
  const { units } = ft.pendingUnits(UNITS_ID, { limit: 2 });
  const items = units.map((u) => ({ key: u.key, text: `譯${u.text.match(/⟦\d+⟧/g)?.join(' ') || ''}` }));
  const result = ft.applyAgentTranslations(UNITS_ID, { items, glossary: { widget: '小工具' } });
  assert.equal(result.saved, 2);
  ft.applyAgentTranslations(UNITS_ID, { items: [], glossary: { 'weight': '重量' } });
  assert.deepEqual(ft.pendingUnits(UNITS_ID, { limit: 1 }).glossary, { widget: '小工具', weight: '重量' });
  assert.throws(() => ft.applyAgentTranslations(UNITS_ID, { items: [], glossary: ['widget'] }), /glossary/);
});

test('a unit can be kept in the original, and that ends the loop', () => {
  const before = ft.pendingUnits(UNITS_ID, { limit: 1 });
  const [unit] = before.units;
  const result = ft.applyAgentTranslations(UNITS_ID, [{ key: unit.key, keep: true }]);
  assert.equal(result.saved, 1);
  assert.equal(ft.pendingUnits(UNITS_ID, { limit: 1 }).remaining, before.remaining - 1);
  const block = ft.readerData(UNITS_ID).blocks.find((b) => b.text === unit.text || b.caption === unit.text);
  assert.ok(block.zh.text === unit.text || block.zh.caption === unit.text);
});

test('previous context is made of paragraphs, not headings', () => {
  let batch = ft.pendingUnits(UNITS_ID, { limit: 100 });
  const items = batch.units.slice(0, -1).map((u) => ({ key: u.key, text: `譯${u.text.match(/⟦\d+⟧/g)?.join(' ') || ''}` }));
  ft.applyAgentTranslations(UNITS_ID, items);
  batch = ft.pendingUnits(UNITS_ID, { limit: 5 });
  assert.ok(batch.previous.length > 0);
  for (const p of batch.previous) assert.notEqual(p.kind, 'heading');
});

test('status and dry run count the same characters', async () => {
  const id = 'brown2020-gpt3';
  await ft.importFulltext(id, { html: MINI, fetchImpl: noNetwork });
  const dry = await engines.translateWithEngine(id, { engine: 'deepl', dryRun: true, settings: { deepl: {} }, env: {} });
  assert.equal(ft.fulltextStatus(id).pending_chars, dry.chars);
});

// ---------- translation tools: failures that should not cost the user twice ----------

test('DeepL: a paragraph it refuses is isolated, remembered, and not sent again', async () => {
  const id = 'chen2023-rgb';
  await ft.importFulltext(id, { html: MINI, fetchImpl: noNetwork });
  const bad = ft.pendingUnits(id, { limit: 100, forAgent: false }).units.find((u) => u.text.startsWith('Small widgets'));
  const sent = [];
  const fakeDeepl = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push(...body.text);
    if (body.text.some((t) => t.startsWith('Small widgets'))) return jsonResponse(400, { message: 'Tag handling parsing failed' });
    return jsonResponse(200, { translations: body.text.map((t) => ({ text: `譯：${t}` })) });
  };
  const opts = { engine: 'deepl', fetchImpl: fakeDeepl, settings: { deepl: {} }, env: { DEEPL_API_KEY: 'k:fx' }, wait: async () => {} };
  const first = await engines.translateWithEngine(id, opts);
  assert.equal(first.stopped, null);
  assert.equal(first.rejected.length, 1);
  assert.equal(first.rejected[0].key, bad.key);
  assert.equal(ft.fulltextStatus(id).rejected, 1);
  assert.equal(first.remaining_after, 1);

  sent.length = 0;
  const again = await engines.translateWithEngine(id, opts);
  assert.equal(sent.length, 0, 'the refused paragraph is not paid for twice');
  assert.equal(again.units, 0);

  const retried = await engines.translateWithEngine(id, { ...opts, retryRejected: true });
  assert.deepEqual(sent, [engines.toDeeplXml(bad.text)]);
  assert.equal(retried.rejected.length, 1);
});

test('OpenAI-compatible endpoint: a dropped connection keeps finished work and resumes', async () => {
  const id = 'saadfalcon2023-ares';
  await ft.importFulltext(id, { html: MINI, fetchImpl: noNetwork });
  let calls = 0;
  const flaky = async (url, init) => {
    calls += 1;
    if (calls > 2) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } });
    const text = JSON.parse(init.body).messages[1].content;
    return jsonResponse(200, { choices: [{ message: { content: `譯：${text}` } }] });
  };
  const opts = { engine: 'openai', fetchImpl: flaky, settings: { openai: { model: 'm' } }, env: {}, wait: async () => {} };
  const result = await engines.translateWithEngine(id, opts);
  assert.equal(result.translated, 2);
  assert.match(result.stopped, /ECONNRESET/);
  assert.equal(ft.fulltextStatus(id).progress.done, 2);
  calls = 0;
  const resumed = await engines.translateWithEngine(id, { ...opts, limit: 1 });
  assert.equal(resumed.translated, 1);
  assert.equal(ft.fulltextStatus(id).progress.done, 3);
});

test('DeepL: a 400 caused by settings stops the run instead of blaming every paragraph', async () => {
  const id = 'wei2022-chain-of-thought';
  await ft.importFulltext(id, { html: MINI, fetchImpl: noNetwork });
  let calls = 0;
  const badSetting = async () => { calls += 1; return jsonResponse(400, { message: "Bad request. Reason: Value for 'formality' not supported." }); };
  const result = await engines.translateWithEngine(id, {
    engine: 'deepl', fetchImpl: badSetting, settings: { deepl: { formality: 'less' } }, env: { DEEPL_API_KEY: 'k:fx' }, wait: async () => {},
  });
  assert.match(result.stopped, /formality/);
  assert.equal(result.rejected.length, 0);
  assert.equal(calls, 1);
  assert.equal(ft.fulltextStatus(id).rejected, 0);
});

test('one broken full text does not hide the others', () => {
  const dir = path.join(process.env.ATLAS_FULLTEXT_DIR, 'hu2021-lora');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'source.json'), '{ not json');
  const list = ft.fulltextStatus();
  const broken = list.find((s) => s.paper_id === 'hu2021-lora');
  assert.ok(broken.error);
  assert.ok(list.some((s) => s.paper_id === OPEN_ID && !s.error));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('status reports how many paragraphs were kept in the original', () => {
  assert.ok(ft.fulltextStatus(UNITS_ID).kept >= 1);
});
