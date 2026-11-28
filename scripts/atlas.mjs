#!/usr/bin/env node
// Paper Atlas command line. No dependencies: `node scripts/atlas.mjs <command>`.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import * as lib from './lib/library.mjs';
import { build } from './lib/build.mjs';
import { validateLibrary } from './lib/validate.mjs';
import { PATHS, loadConfig, loadPapers, readPrompt } from './lib/store.mjs';
import * as fulltext from './lib/fulltext/index.mjs';
import { translateWithEngine } from './lib/fulltext/engines.mjs';

const HELP = `Paper Atlas CLI

用法：node scripts/atlas.mjs <command> [options]

查詢
  overview                          文獻庫概況：領域、分類、篇數、最近加入
  list [--category id] [--tag t] [--sort added-desc|added-asc|published-desc|published-asc|title]
  show <id>                         一篇 paper 的完整紀錄
  neighbors <id>                    與這篇有關的庫內 paper：雙向的關聯、引用、被引用、共用 tag
  search <關鍵字…> [--limit n]       在文獻庫裡搜尋
  context                           給 LLM 讀的精簡總覽（每篇一行 + 關聯）
  refs [--min-cited-by n] [--cited-by id,id] [--limit n]
                                    被庫內 paper 引用、但尚未收錄的文獻
  history [--limit n]               過去的搜尋紀錄
  prompt <paper-intro|research-advice|fulltext-translate>
                                    印出 prompt 全文

新增（每次找 paper 都要照這個順序）
  check --title "…" [--arxiv id] [--doi id]
                                    檢查是否已收錄或曾被拒絕；exit 0 = 新的，1 = 已收錄，2 = 曾拒絕
  add <file.json> [--by name] [--override-rejected]
                                    驗證格式 + 去重後寫入 data/papers/
  reject --title "…" --reason "…" [--arxiv id] [--doi id] [--topic "…"]
                                    記錄評估後不收錄的 paper，下次不再重看
  log-search --topic "…" [--queries "a;b"] [--sources "arxiv,semantic-scholar"] [--added id,id] [--rejected n] [--note "…"]

研究建議
  save-advice <file.md | -> --title "…" [--stage "…"] [--summary "…"] [--publish]
                                    預設存到 advice-private/（不進 git）；--publish 才會出現在網站
                                    檔名給 - 表示從標準輸入讀取報告本文

全文對照閱讀（只在本機；全文與譯文存在不進 git 的 fulltext/）
  fulltext import <id> [--html 檔案] [--url 網址] [--license 授權網址]
                                    從 arXiv HTML 版（或存下的 HTML 檔）匯入全文
  fulltext status [<id>]            匯入了哪些、授權、翻譯進度、還要翻多少字元
  fulltext pending <id> [--limit 20]
                                    agent 用：取出待翻段落（只限開放授權的論文）
  fulltext apply <id> <file.json>   agent 用：寫入譯文 [{"key","text"}]，檢查佔位符後存檔
  fulltext translate <id> [--engine deepl|openai] [--limit n] [--dry-run]
                                    用設定的翻譯工具翻譯（任何授權皆可；金鑰從環境變數讀取）

維護
  sync-mode [local|commit|push]     不加參數：顯示這台電腦改完資料後的收尾方式與步驟
                                    加參數：設定這台電腦的收尾方式（存在不進 git 的 config/local.json）
  validate                          檢查所有 paper 的格式、重複與關聯
  build                             validate 後產生 site/data/（網站讀的資料）
  serve [--port 4173] [--host 127.0.0.1]
                                    build 後在本機預覽網站；對照閱讀頁只在這裡看得到

所有指令加上 --json 會輸出 JSON。`;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[key] = true;
      else { flags[key] = next; i += 1; }
    } else positional.push(arg);
  }
  return { positional, flags };
}

const list = (value, sep = ',') => (typeof value === 'string' ? value.split(sep).map((s) => s.trim()).filter(Boolean) : []);
const out = (value) => console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));

function printCards(cards) {
  if (cards.length === 0) return out('（沒有符合的 paper）');
  for (const c of cards) {
    out(`${c.id}\n  [${c.category}] ${c.one_liner}\n  ${c.title}（${c.venue}，發表 ${c.published}，加入 ${String(c.added_at).slice(0, 10)}）`);
  }
}

function serve(port, host = '127.0.0.1') {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
  const sendJson = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': types['.json'], 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  http
    .createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      // Full texts and translations exist only here, on this machine. The deployed
      // site is static and has no /local/ path, so the reading page is not available there.
      if (urlPath === '/local/fulltext/index.json') {
        return sendJson(res, 200, fulltext.fulltextStatus().map((s) => ({ id: s.paper_id, progress: s.progress, license: s.license.label })));
      }
      const read = /^\/local\/fulltext\/([a-z0-9-]+)\.json$/.exec(urlPath);
      if (read) {
        if (!fulltext.hasFulltext(read[1])) return sendJson(res, 404, { error: 'not imported' });
        try { return sendJson(res, 200, fulltext.readerData(read[1])); } catch (error) { return sendJson(res, 500, { error: error.message }); }
      }
      let file = path.normalize(path.join(PATHS.site, urlPath));
      if (!file.startsWith(PATHS.site)) { res.writeHead(403); return res.end(); }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
      if (!fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      return fs.createReadStream(file).pipe(res);
    })
    .listen(port, host, () => {
      console.log(`Paper Atlas 預覽：http://localhost:${port}`);
      if (host !== '127.0.0.1' && host !== 'localhost') console.warn(`注意：綁定在 ${host}，同一個網路上的其他人也看得到對照閱讀頁（論文全文與譯文）。`);
    });
}

async function fulltextCommand([sub, id, file], flags, json) {
  const show = (value) => out(value);
  switch (sub) {
    case 'import': {
      if (!id) throw new Error('用法：fulltext import <id> [--html 檔案] [--url 網址] [--license 授權網址]');
      return show(await fulltext.importFulltext(id, { html: flags.html, url: flags.url, license: flags.license }));
    }
    case 'status': {
      const status = fulltext.fulltextStatus(id);
      if (json) return show(status);
      const rows = Array.isArray(status) ? status : [status];
      if (!rows.length) return show('還沒有匯入任何全文。用 fulltext import <id> 匯入。');
      for (const s of rows) {
        show(`${s.paper_id}\n  授權：${s.license.label}（${s.agent_allowed ? '可由 agent 翻譯' : '只能用翻譯工具翻譯'}）\n  進度：${s.progress.done} / ${s.progress.total} 段，待翻約 ${s.pending_chars} 字元${s.engines.length ? `\n  譯者：${s.engines.join('、')}` : ''}`);
      }
      return undefined;
    }
    case 'pending': {
      if (!id) throw new Error('用法：fulltext pending <id> [--limit 20]');
      return show(fulltext.pendingUnits(id, { limit: Number(flags.limit) || 20 }));
    }
    case 'apply': {
      if (!id || !file) throw new Error('用法：fulltext apply <id> <file.json>（內容：[{"key": "...", "text": "..."}]）');
      const items = JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8'));
      const result = fulltext.applyAgentTranslations(id, items);
      if (result.rejected.length) process.exitCode = 1;
      return show(result);
    }
    case 'translate': {
      if (!id) throw new Error('用法：fulltext translate <id> [--engine deepl|openai] [--limit n] [--dry-run]');
      const result = await translateWithEngine(id, {
        engine: typeof flags.engine === 'string' ? flags.engine : undefined,
        limit: flags.limit ? Number(flags.limit) : undefined,
        dryRun: Boolean(flags['dry-run']),
      });
      if (result.stopped) process.exitCode = 1;
      return show(result);
    }
    default:
      throw new Error('用法：fulltext <import|status|pending|apply|translate> …（執行 node scripts/atlas.mjs help 看說明）');
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest);
  const json = Boolean(flags.json);

  switch (command) {
    case 'overview': return out(lib.overview());
    case 'list': {
      const cards = lib.listPapers({ category: flags.category, tag: flags.tag, sort: flags.sort || 'added-desc' });
      return json ? out(cards) : printCards(cards);
    }
    case 'show': return out(lib.getPaper(positional[0]));
    case 'neighbors': return out(lib.neighbors(positional[0]));
    case 'search': {
      const cards = lib.searchPapers(positional.join(' '), { limit: Number(flags.limit) || 10 });
      return json ? out(cards) : printCards(cards);
    }
    case 'context': return out(lib.libraryContext());
    case 'refs': {
      const refs = lib.missingReferences({
        minCitedBy: Number(flags['min-cited-by']) || 1,
        citedBy: flags['cited-by'] ? list(flags['cited-by']) : null,
        limit: Number(flags.limit) || 50,
      });
      if (json) return out(refs);
      if (refs.length === 0) return out('（沒有符合的參考文獻）');
      for (const r of refs) {
        const id = r.arxiv ? `arXiv:${r.arxiv}` : r.doi ? `doi:${r.doi}` : '無 ID';
        out(`被 ${r.cited_by.length} 篇引用｜${r.title}（${r.year ?? '年份不明'}，${id}）\n  引用它的：${r.cited_by.join('、')}`);
      }
      return undefined;
    }
    case 'history': return out(lib.searchHistory({ limit: Number(flags.limit) || 20 }));
    case 'prompt': return out(readPrompt(positional[0]));
    case 'check': {
      const result = lib.checkDuplicate({ title: flags.title, arxiv: flags.arxiv, doi: flags.doi });
      out(result);
      process.exitCode = { new: 0, in_library: 1, rejected_before: 2 }[result.status];
      return undefined;
    }
    case 'add': {
      if (!positional[0]) throw new Error('用法：add <file.json>');
      const input = JSON.parse(fs.readFileSync(positional[0], 'utf8'));
      const result = lib.addPaper(input, {
        by: typeof flags.by === 'string' ? flags.by : 'agent',
        overrideRejected: Boolean(flags['override-rejected']),
        keepAddedAt: Boolean(flags['keep-added-at']),
      });
      out(result);
      if (!result.ok) process.exitCode = 1;
      return undefined;
    }
    case 'reject': {
      const result = lib.rejectPaper({ title: flags.title, arxiv: flags.arxiv, doi: flags.doi, reason: flags.reason, topic: flags.topic });
      out(result);
      if (!result.ok) process.exitCode = 1;
      return undefined;
    }
    case 'log-search':
      return out(lib.logSearch({
        topic: flags.topic, queries: list(flags.queries, ';'), sources: list(flags.sources),
        added: list(flags.added), rejected: Number(flags.rejected) || 0, note: flags.note,
      }));
    case 'save-advice': {
      if (!positional[0]) throw new Error('用法：save-advice <file.md> --title "…"');
      return out(lib.saveAdvice({
        title: flags.title, stage: flags.stage || '', summary: flags.summary || '',
        body: fs.readFileSync(positional[0] === '-' ? 0 : positional[0], 'utf8'), publish: Boolean(flags.publish),
      }));
    }
    case 'sync-mode': {
      const info = positional[0] ? lib.setSyncMode(positional[0]) : lib.syncInfo();
      if (json) return out(info);
      out(`同步設定：${info.mode}（來源：${info.source}）\n${info.summary}\n\n改完資料後：\n1. ${info.first.replace(/：$/, '')}\n${info.steps.map((s, i) => `${i + 2}. ${s}`).join('\n')}\n\n${info.note}`);
      if (info.saved_to) out(`\n已存到 ${info.saved_to}`);
      return undefined;
    }
    case 'validate': {
      const report = validateLibrary(loadPapers(), loadConfig());
      report.warnings.forEach((w) => console.warn(`警告  ${w}`));
      report.errors.forEach((e) => console.error(`錯誤  ${e}`));
      out(report.errors.length ? `驗證失敗：${report.errors.length} 個錯誤` : `驗證通過（${loadPapers().length} 篇，${report.warnings.length} 個警告）`);
      if (report.errors.length) process.exitCode = 1;
      return undefined;
    }
    case 'build': {
      const result = build();
      if (!result.ok) {
        result.errors.forEach((e) => console.error(`錯誤  ${e}`));
        out(`build 失敗：${result.errors.length} 個錯誤`);
        process.exitCode = 1;
        return undefined;
      }
      result.warnings.forEach((w) => console.warn(`警告  ${w}`));
      return out(`已產生 ${result.output}：${result.papers} 篇 paper、圖譜 ${result.graph_nodes} 個節點 / ${result.graph_edges} 條邊、${result.advice_reports} 份建議報告`);
    }
    case 'serve': {
      const result = build();
      if (!result.ok) { result.errors.forEach((e) => console.error(`錯誤  ${e}`)); process.exitCode = 1; return undefined; }
      return serve(Number(flags.port) || 4173, typeof flags.host === 'string' ? flags.host : '127.0.0.1');
    }
    case 'fulltext':
      return fulltextCommand(positional, flags, json);
    case undefined:
    case 'help':
    case '--help':
      return out(HELP);
    default:
      throw new Error(`不認得的指令「${command}」。執行 node scripts/atlas.mjs help 看所有指令。`);
  }
}

main().catch((error) => {
  console.error(`錯誤：${error.message}`);
  process.exitCode = 1;
});
