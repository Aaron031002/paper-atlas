// Which papers may the agent translate? Only those whose license lets anyone
// adapt them. Translations never leave this machine either way (see
// docs/superpowers/specs/2026-11-28-bilingual-reader-design.md).

const NONEXCLUSIVE = 'http://arxiv.org/licenses/nonexclusive-distrib/1.0/';

const CC_HOSTS = new Set(['creativecommons.org', 'www.creativecommons.org']);
const ARXIV_HOSTS = new Set(['arxiv.org', 'www.arxiv.org']);

/** @returns {{url: string|null, label: string, class: 'open'|'restricted'}} */
export function classifyLicense(url) {
  if (!url) return { url: null, label: '查不到授權', class: 'restricted' };
  let parsed;
  try { parsed = new URL(String(url)); } catch { return { url: null, label: '其他授權', class: 'restricted' }; }
  if (!/^https?:$/.test(parsed.protocol)) return { url: null, label: '其他授權', class: 'restricted' };
  const host = parsed.hostname.toLowerCase();
  const p = parsed.pathname.toLowerCase();
  if (CC_HOSTS.has(host)) {
    const cc = /^\/licenses\/([a-z]+(?:-[a-z]+)*)[/-]([\d.]+)/.exec(p);
    if (cc) return { url, label: `CC ${cc[1].toUpperCase()} ${cc[2]}`, class: 'open' };
    if (p.startsWith('/publicdomain/zero')) return { url, label: 'CC0', class: 'open' };
    if (p.startsWith('/publicdomain/mark')) return { url, label: '公有領域', class: 'open' };
  }
  if (ARXIV_HOSTS.has(host) && p.startsWith('/licenses/nonexclusive-distrib')) {
    return { url, label: 'arXiv 預設授權（non-exclusive）', class: 'restricted' };
  }
  return { url, label: '其他授權', class: 'restricted' };
}

/**
 * Find the paper's license in an arXiv page: the "view license" link on an abs
 * page, or the "License:" line at the top of an HTML paper. On a paper page only
 * the part before <article> is read, so a link inside the paper cannot pose as
 * the license.
 */
export function detectLicense(html) {
  if (!html) return null;
  const cut = html.indexOf('<article');
  const head = cut >= 0 ? html.slice(0, cut) : html;
  const view = /<a[^>]+href="([^"]+)"[^>]*>\s*view license/i.exec(head);
  if (view) return view[1];
  const abs = /class="abs-license"[\s\S]{0,400}?href="([^"]+)"/i.exec(head);
  if (abs) return abs[1];
  const link = /href="(https?:\/\/(?:www\.)?(?:creativecommons\.org\/(?:licenses|publicdomain)\/[^"]+|arxiv\.org\/licenses\/[^"]+))"/i.exec(head);
  if (link) return link[1];
  const text = head.replace(/<[^>]+>/g, ' ');
  if (/License:\s*arXiv\.org perpetual non-exclusive license/i.test(text)) return NONEXCLUSIVE;
  const cc = /License:\s*CC[\s-]*(BY|ZERO|0)(?:[- ](NC-SA|NC-ND|SA|NC|ND))?\s*([\d.]+)?/i.exec(text);
  if (cc) {
    if (/^(ZERO|0)$/i.test(cc[1])) return 'https://creativecommons.org/publicdomain/zero/1.0/';
    return `https://creativecommons.org/licenses/${['by', cc[2]].filter(Boolean).join('-').toLowerCase()}/${cc[3] || '4.0'}/`;
  }
  return null;
}
