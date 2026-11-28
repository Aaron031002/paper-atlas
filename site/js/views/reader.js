// Side-by-side reading: the original on the left, the Chinese translation on the
// right, one paragraph per row so the two always line up.
//
// The data comes from /local/fulltext/<id>.json, which only `node scripts/atlas.mjs
// serve` provides. The deployed site has no such path, so this page shows nothing
// of the paper there.
import { esc, localDate, prefs } from '../util.js';

const MODES = [
  { id: 'both', label: '並排' },
  { id: 'zh', label: '只看中文' },
  { id: 'en', label: '只看英文' },
];
const LABELS_ZH = [[/^Figure/i, '圖'], [/^Fig\./i, '圖'], [/^Table/i, '表'], [/^Algorithm/i, '演算法'], [/^Listing/i, '程式碼']];
const ENGINE_NAMES = { agent: 'Claude（agent）', deepl: 'DeepL', openai: '本機或自訂模型' };

const safeMath = (s) => typeof s === 'string' && s.startsWith('<math') && !/<(script|iframe|object|embed|style)|\son\w+=|javascript:/i.test(s);
const safeTable = (s) => typeof s === 'string' && !/<(script|iframe|object|embed|style|img)|\son\w+=|javascript:/i.test(s);

/** Text with ⟦n⟧ placeholders → HTML, with math, citations, code and note marks put back. */
function rich(text, inline) {
  return esc(text || '').replace(/⟦(\d+)⟧/g, (token, n) => {
    const item = inline?.[n];
    if (!item) return token;
    if (item.type === 'math') return safeMath(item.mathml) ? `<span class="m">${item.mathml}</span>` : `<code>${esc(item.tex)}</code>`;
    if (item.type === 'cite') return `<span class="cite">${esc(item.text)}</span>`;
    if (item.type === 'note') return `<sup class="fn">${esc(item.text)}</sup>`;
    return `<code>${esc(item.text)}</code>`;
  });
}

const zhLabel = (label) => {
  for (const [re, zh] of LABELS_ZH) if (re.test(label)) return label.replace(re, zh).replace(/\s+/, ' ');
  return label;
};

const missing = '<p class="missing">尚未翻譯</p>';
// In "Chinese only" mode, a row without a translation shows the original instead of an empty gap.
const missingClass = (b) => ((b.text && b.type !== 'code' && !b.zh?.text) || (b.caption && !b.zh?.caption) ? ' is-missing' : '');
// Links come from third-party pages; only plain web addresses become links.
const safeHref = (url) => typeof url === 'string' && /^https?:\/\//i.test(url);
const cell = (lang, html) => `<div class="${lang}" lang="${lang === 'en' ? 'en' : 'zh-Hant'}">${html}</div>`;

function rowsHtml(data, sourceUrl) {
  let paragraphNumber = 0;
  const out = [];
  for (const b of data.blocks) {
    const flags = [b.appendix && 'is-appendix', b.abstract && 'is-abstract'].filter(Boolean).join(' ');
    const zh = b.zh || {};
    switch (b.type) {
      case 'heading': {
        if (b.level === 0) break; // the title is in the page header
        const num = b.number ? `<span class="num">${esc(b.number)}</span>` : '';
        out.push(`<div class="row row-h level-${b.level} ${flags}${missingClass(b)}" id="r-${b.id}" data-toc="${b.level}">
          ${cell('en', `<h2>${num}${rich(b.text, b.inline)}</h2>`)}
          ${cell('zh', zh.text ? `<h2>${num}${rich(zh.text, b.inline)}</h2>` : missing)}
        </div>`);
        break;
      }
      case 'paragraph': {
        paragraphNumber += 1;
        const list = b.list ? ` is-list depth-${Math.min(b.depth || 0, 3)}` : '';
        const marker = b.marker ? `<span class="marker">${esc(b.marker)}</span>` : '';
        out.push(`<div class="row row-p ${flags}${list}${missingClass(b)}" id="r-${b.id}" data-n="${paragraphNumber}">
          ${cell('en', `<p>${marker}${rich(b.text, b.inline)}</p>`)}
          ${cell('zh', zh.text ? `<p>${marker}${rich(zh.text, b.inline)}</p>` : missing)}
        </div>`);
        break;
      }
      case 'footnote':
        out.push(`<div class="row row-fn ${flags}${missingClass(b)}" id="r-${b.id}">
          ${cell('en', `<p><sup class="fn">${esc(b.marker)}</sup>${rich(b.text, b.inline)}</p>`)}
          ${cell('zh', zh.text ? `<p><sup class="fn">${esc(b.marker)}</sup>${rich(zh.text, b.inline)}</p>` : missing)}
        </div>`);
        break;
      case 'equation':
        out.push(`<div class="row row-wide row-eq ${flags}" id="r-${b.id}">
          <div class="eq">${safeMath(b.mathml) ? b.mathml : `<code>${esc(b.tex)}</code>`}</div>
          ${b.number ? `<span class="eqno">${esc(b.number)}</span>` : ''}
        </div>`);
        break;
      case 'figure':
      case 'table':
      case 'code': {
        const caption = b.caption || b.label ? `<div class="row row-cap${missingClass({ caption: b.caption, zh: b.zh })}">
            ${cell('en', `<p>${b.label ? `<b>${esc(b.label)}</b> ` : ''}${rich(b.caption, b.inline)}</p>`)}
            ${cell('zh', b.caption && !zh.caption ? missing : `<p>${b.label ? `<b>${esc(zhLabel(b.label))}</b> ` : ''}${rich(zh.caption || '', b.inline)}</p>`)}
          </div>` : '';
        let body = '';
        if (b.type === 'figure') {
          body = b.images?.length
            ? `<div class="imgs">${b.images.map((src) => `<img src="${esc(src)}" alt="${esc(b.label || 'figure')}" loading="lazy">`).join('')}</div>`
            : `<p class="no-image">這張圖是向量圖，這裡無法顯示。${safeHref(sourceUrl) ? `<a href="${esc(sourceUrl)}${b.anchor ? `#${esc(b.anchor)}` : ''}" target="_blank" rel="noopener">在原文查看</a>` : ''}</p>`;
        } else if (b.type === 'table') {
          body = b.html && safeTable(b.html)
            ? `<div class="table-scroll">${b.html}</div>`
            : (b.images || []).map((src) => `<img src="${esc(src)}" alt="${esc(b.label || 'table')}" loading="lazy">`).join('');
        } else {
          body = `<pre class="code">${esc(b.text || '')}</pre>`;
        }
        // Tables read caption-first, figures caption-last, as in the papers themselves.
        out.push(`<figure class="row row-wide row-${b.type} ${flags}" id="r-${b.id}">${b.type === 'figure' ? body + caption : caption + body}</figure>`);
        break;
      }
      default:
        break;
    }
  }
  return out.join('\n');
}

function notAvailable(main, id, ctx, reason) {
  const paper = ctx.papers.get(id);
  main.className = 'page';
  main.innerHTML = reason === 'not-local'
    ? `<div class="notice">
        <h1>對照閱讀只在你的電腦上可用</h1>
        <p>論文全文與譯文不會放上線上網站。在專案資料夾執行下面的指令，再開啟 <code>http://localhost:4173/#/read/${esc(id)}</code>：</p>
        <pre><code>node scripts/atlas.mjs serve</code></pre>
        ${paper ? `<p><a href="#/paper/${esc(id)}">回到「${esc(paper.title)}」的介紹</a></p>` : ''}
      </div>`
    : `<div class="notice">
        <h1>這篇還沒有匯入全文</h1>
        <p>請 agent 幫你做對照閱讀，例如：「幫我做 ${esc(paper?.title || id)} 的對照閱讀」。流程寫在 <code>.claude/skills/fulltext-translate/SKILL.md</code>。</p>
        ${paper ? `<p><a href="#/paper/${esc(id)}">回到介紹頁</a></p>` : ''}
      </div>`;
}

export async function renderReader(main, ctx, { params }) {
  const id = params[0];
  const local = await ctx.localFulltexts();
  if (!local) return notAvailable(main, id, ctx, 'not-local');
  let data;
  try {
    const res = await fetch(`local/fulltext/${encodeURIComponent(id)}.json`, { cache: 'no-store' });
    if (res.status === 404) return notAvailable(main, id, ctx, 'not-imported');
    if (!res.ok) throw new Error(`讀取全文失敗（${res.status}）`);
    data = await res.json();
  } catch (error) {
    main.className = 'page';
    main.innerHTML = `<div class="notice"><h1>讀取全文失敗</h1><p>${esc(error.message)}</p></div>`;
    return undefined;
  }

  const paper = ctx.papers.get(id);
  const cat = paper ? ctx.category(paper.category) : { color: '#5b6678', name: '' };
  const titleBlock = data.blocks.find((b) => b.type === 'heading' && b.level === 0);
  const pct = data.progress.total ? Math.round((data.progress.done / data.progress.total) * 100) : 100;
  const engines = data.engines.map((e) => e.replace(/^(\w+)/, (m) => ENGINE_NAMES[m] || m)).join('、') || '尚無';
  const toc = data.blocks.filter((b) => b.type === 'heading' && b.level >= 1 && b.level <= 2);
  let mode = prefs.get('reader-mode', 'both');
  if (!MODES.some((m) => m.id === mode)) mode = 'both';

  main.className = 'page-reader';
  main.style.setProperty('--cat', cat.color);
  main.innerHTML = `
    <aside class="reader-toc" aria-label="目錄">
      <a class="reader-back" href="#/paper/${esc(id)}">回到介紹</a>
      <details class="toc-box" open>
        <summary>目錄</summary>
        <ol>${toc.map((h) => `<li class="toc-l${h.level}"><a href="#r-${h.id}" data-target="r-${h.id}">${h.number ? `<span class="num">${esc(h.number)}</span>` : ''}${esc((h.zh?.text || h.text).replace(/⟦\d+⟧/g, ''))}</a></li>`).join('')}</ol>
      </details>
    </aside>
    <article class="reader">
      <header class="reader-head">
        ${cat.name ? `<span class="chip">${esc(cat.name)}</span>` : ''}
        <h1 lang="en">${rich(titleBlock?.text || data.title, titleBlock?.inline)}</h1>
        ${titleBlock?.zh?.text ? `<p class="title-zh" lang="zh-Hant">${rich(titleBlock.zh.text, titleBlock.inline)}</p>` : ''}
        <dl class="facts">
          <div><dt>原文</dt><dd>${safeHref(data.source.url) ? `<a href="${esc(data.source.url)}" target="_blank" rel="noopener">${data.source.kind === 'ar5iv' ? 'ar5iv' : 'arXiv HTML'}</a>` : '本機檔案'}</dd></div>
          <div><dt>授權</dt><dd>${safeHref(data.license.url) ? `<a href="${esc(data.license.url)}" target="_blank" rel="noopener">${esc(data.license.label)}</a>` : esc(data.license.label)}${data.license.source === 'user' ? '<span class="fact-note">（使用者指定）</span>' : ''}</dd></div>
          <div><dt>譯者</dt><dd>${esc(engines)}</dd></div>
          <div><dt>匯入</dt><dd>${esc(localDate(data.source.fetched_at))}</dd></div>
        </dl>
        <div class="progress" role="img" aria-label="已翻譯 ${data.progress.done} / ${data.progress.total} 段">
          <div class="bar"><span style="width:${pct}%"></span></div>
          <span>已翻譯 ${data.progress.done} / ${data.progress.total} 段</span>
        </div>
        <p class="local-note">全文與譯文只存在這台電腦上，不會出現在線上網站。</p>
      </header>
      <div class="reader-bar">
        <span class="lab en" aria-hidden="true">English</span><span class="lab zh" aria-hidden="true">中文</span>
        <div class="modes" role="radiogroup" aria-label="檢視方式">
          ${MODES.map((m) => `<button type="button" role="radio" data-mode="${m.id}" aria-checked="${m.id === mode}">${m.label}</button>`).join('')}
        </div>
      </div>
      <div class="reader-body mode-${mode}">${rowsHtml(data, data.source.url)}</div>
    </article>`;

  const body = main.querySelector('.reader-body');
  const bar = main.querySelector('.reader-bar');
  bar.className = `reader-bar mode-${mode}`;
  main.querySelector('.modes').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-mode]');
    if (!btn) return;
    mode = btn.dataset.mode;
    prefs.set('reader-mode', mode);
    body.className = `reader-body mode-${mode}`;
    bar.className = `reader-bar mode-${mode}`;
    main.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === mode)));
  });

  // The table of contents links scroll within the page instead of changing the route.
  const tocBox = main.querySelector('.toc-box');
  if (window.matchMedia('(max-width: 820px)').matches) tocBox.open = false;
  main.querySelector('.reader-toc ol').addEventListener('click', (ev) => {
    const link = ev.target.closest('a[data-target]');
    if (!link) return;
    ev.preventDefault();
    document.getElementById(link.dataset.target)?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    if (window.matchMedia('(max-width: 820px)').matches) tocBox.open = false;
  });

  // Mark the section being read.
  const links = new Map([...main.querySelectorAll('.reader-toc a[data-target]')].map((a) => [a.dataset.target, a]));
  const observer = new IntersectionObserver((entries) => {
    const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (!visible) return;
    links.forEach((a) => a.removeAttribute('aria-current'));
    links.get(visible.target.id)?.setAttribute('aria-current', 'location');
  }, { rootMargin: '-120px 0px -65% 0px' });
  main.querySelectorAll('.row-h[data-toc]').forEach((row) => { if (links.has(row.id)) observer.observe(row); });

  return () => observer.disconnect();
}
