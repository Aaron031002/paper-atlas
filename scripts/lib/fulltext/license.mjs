// Which papers may the agent translate? Only those whose license lets anyone
// adapt them. Translations never leave this machine either way (see
// docs/superpowers/specs/2026-11-28-bilingual-reader-design.md).

const NONEXCLUSIVE = 'http://arxiv.org/licenses/nonexclusive-distrib/1.0/';

/** @returns {{url: string|null, label: string, class: 'open'|'restricted'}} */
export function classifyLicense(url) {
  if (!url) return { url: null, label: '查不到授權', class: 'restricted' };
  const u = String(url).toLowerCase();
  const cc = /creativecommons\.org\/licenses\/([a-z]+(?:-[a-z]+)*)[/-]([\d.]+)/.exec(u);
  if (cc) return { url, label: `CC ${cc[1].toUpperCase()} ${cc[2]}`, class: 'open' };
  if (/creativecommons\.org\/publicdomain\/zero/.test(u)) return { url, label: 'CC0', class: 'open' };
  if (/creativecommons\.org\/publicdomain\/mark/.test(u)) return { url, label: '公有領域', class: 'open' };
  if (/arxiv\.org\/licenses\/nonexclusive-distrib/.test(u)) return { url, label: 'arXiv 預設授權（non-exclusive）', class: 'restricted' };
  return { url, label: '其他授權', class: 'restricted' };
}

/**
 * Find the paper's license in an arXiv page: the "view license" link on an abs
 * page, or the "License:" line at the top of an HTML paper. Only looks before
 * the paper body, so a license mentioned inside the paper is not mistaken for it.
 */
export function detectLicense(html) {
  if (!html) return null;
  const view = /<a[^>]+href="([^"]+)"[^>]*>\s*view license/i.exec(html);
  if (view) return view[1];
  const abs = /class="abs-license"[\s\S]{0,400}?href="([^"]+)"/i.exec(html);
  if (abs) return abs[1];
  const cut = html.indexOf('<article');
  const head = cut > 0 ? html.slice(0, cut) : html.slice(0, 30000);
  const link = /href="(https?:\/\/(?:creativecommons\.org\/(?:licenses|publicdomain)\/[^"]+|arxiv\.org\/licenses\/[^"]+))"/i.exec(head);
  if (link) return link[1];
  const text = head.replace(/<[^>]+>/g, ' ');
  if (/License:\s*arXiv\.org perpetual non-exclusive license/i.test(text)) return NONEXCLUSIVE;
  const cc = /License:\s*CC\s*(BY|ZERO|0)(?:[- ](SA|NC|ND|NC-SA|NC-ND))?\s*([\d.]+)?/i.exec(text);
  if (cc) {
    if (/^(ZERO|0)$/i.test(cc[1])) return 'https://creativecommons.org/publicdomain/zero/1.0/';
    return `https://creativecommons.org/licenses/${['by', cc[2]].filter(Boolean).join('-').toLowerCase()}/${cc[3] || '4.0'}/`;
  }
  return null;
}
