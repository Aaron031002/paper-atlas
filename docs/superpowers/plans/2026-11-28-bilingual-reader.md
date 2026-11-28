# 全文對照閱讀 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在本機匯入 arXiv 論文全文、以段落為單位翻譯並快取，於只在本機可見的閱讀頁左右對照顯示。

**Architecture:** 匯入器把 LaTeXML HTML 轉成區塊存在 git 忽略的 `fulltext/<id>/source.json`；譯文以段落原文 SHA-1 為鍵存在 `zh.json`。agent 透過 `pending`/`apply` 翻譯開放授權論文，DeepL 或 OpenAI 相容端點透過 `translate` 翻譯任何論文。`serve` 只綁 127.0.0.1，在 `/local/` 提供合併後的資料給 `#/read/<id>`。

**Tech Stack:** Node.js 18+ 內建模組（`node:test`、`fetch`、`crypto`），無 npm 相依；前端純 JS 與 CSS；數學式用瀏覽器原生 MathML。

**Spec:** `docs/superpowers/specs/2026-11-28-bilingual-reader-design.md`

## Global Constraints

- 不新增任何 npm 相依；Node.js 18 以上。
- `fulltext/` 列在 `.gitignore`；`build` 不讀取它；只有 `serve` 在 `/local/` 提供它；`serve` 只綁 `127.0.0.1`。
- 授權分類：任何 `creativecommons.org/licenses/*`、`creativecommons.org/publicdomain/*` → `open`；其他或查不到 → `restricted`。
- `pending`（agent 翻譯）對 `restricted` 一律拒絕。
- 行內數學式與引用以 `⟦n⟧` 佔位；譯文的佔位符集合必須與原文完全相同才寫入。
- API 金鑰只從環境變數讀取（`DEEPL_API_KEY`、`OPENAI_API_KEY`），不寫入任何檔案。
- 譯文語言：繁體中文（台灣用語）；DeepL 目標語言 `ZH-HANT`。
- 不把任何論文全文（含測試範本）commit 進 repo；commit 的測試只用自寫的小型 LaTeXML 片段。

## Review Focus

1. 論文沒有 arXiv ID 或沒有 HTML 版 → 匯入失敗並說明可用 `--html`，不留下半成品。（Task 3 測試）
2. 譯文漏掉或改動佔位符 → 該段不寫入，回報段落 id。（Task 4 測試）
3. 論文改版後重新匯入 → 未變動段落沿用舊譯文，只有新段落待翻。（Task 4 測試）
4. DeepL 額度用完（HTTP 456）或網路中斷 → 已翻好的段落保留，訊息說明原因。（Task 4 測試，以假 fetch）
5. 在線上網站開啟 `#/read/<id>` → 顯示「只在本機可用」，介紹頁不出現按鈕。（Task 5 瀏覽器檢查）

---

### Task 1: HTML 解析器

**Files:** Create `scripts/lib/html.mjs`；Test `tests/html.test.mjs`

**Interfaces — Produces:**
- `parseHtml(text: string) → Node`，`Node = { tag: string|null, attrs: Record<string,string>, children: Node[], text?: string, parent }`（文字節點 `tag === null`）
- `findAll(node, pred) → Node[]`、`find(node, pred) → Node|null`、`hasClass(node, cls) → boolean`、`textOf(node) → string`、`decodeEntities(s) → string`

- [ ] 測試：巢狀結構、void 元素（`img`、`br`）、`/>` 自閉合（MathML）、註解與 `<script>` 內容被略過、`&amp;`/`&#x1D41E;` 解碼、多餘的結束標籤不崩潰。
- [ ] 實作並通過；`node --test tests/` 通過。

### Task 2: LaTeXML 抽取

**Files:** Create `scripts/lib/fulltext/extract.mjs`；Test `tests/extract.test.mjs`、`tests/fixtures/latexml-mini.html`（自寫）

**Interfaces — Consumes:** Task 1。**Produces:** `extractBlocks(root: Node, { pageUrl: string }) → { title: string, blocks: Block[] }`

`Block` 型別：
- `{ id, type:'heading', level:1|2|3|4, number:string, text }`
- `{ id, type:'paragraph', text, inline:{[n]:Inline}, list?:'bullet'|'number', marker?:string, appendix?:true, abstract?:true }`
- `{ id, type:'footnote', marker, text, inline }`
- `{ id, type:'equation', mathml:string, tex:string, number:string }`
- `{ id, type:'figure', label, images:string[], caption, inline }`
- `{ id, type:'table', label, html:string, caption, inline }`
- `{ id, type:'code', text }`
- `Inline = { type:'math', tex, mathml } | { type:'cite', text } | { type:'code', text }`

區塊 id 依序 `b0001`…；圖片網址以 `new URL(src, pageUrl)` 轉成絕對網址；跳過 `ltx_bibliography`、導覽列、作者區；MathML 只保留白名單元素與屬性、去掉 `annotation`。

- [ ] 測試（mini fixture）：摘要段落 `abstract:true`；章節標題 `number:'1'`；行內數學變成 `⟦1⟧` 且 `inline['1'].type==='math'`；引用變成佔位符；註腳成為獨立區塊且不留在段落文字裡；圖有絕對圖片網址與圖說；行間公式有編號；清單項目有 marker；參考文獻被跳過；MathML 不含 `annotation`、`id`、`class`。
- [ ] 測試（真實範本，僅本機；設定 `ATLAS_FIXTURES` 才執行）：每份都能解析、至少一個 heading 與 20 個 paragraph、段落文字不含 `<` 或 `ltx_`、每個 `⟦n⟧` 都有對應 inline。
- [ ] 實作並通過。

### Task 3: 匯入、授權、存放

**Files:** Create `scripts/lib/fulltext/store.mjs`、`scripts/lib/fulltext/license.mjs`、`scripts/lib/fulltext/import.mjs`；Modify `scripts/lib/store.mjs`（`PATHS.fulltext`）、`.gitignore`、`scripts/atlas.mjs`；Test `tests/fulltext-import.test.mjs`

**Interfaces — Produces:**
- `classifyLicense(url: string|null) → { url, label, class: 'open'|'restricted' }`
- `detectLicense(htmlText) → string|null`
- `importFulltext(paperId, { html?: string (檔案路徑), url?: string, license?: string, fetchImpl? }) → Promise<{ ok, paper_id, blocks, units, chars, license }>`
- `loadSource(id)`、`saveSource(id, src)`、`loadTranslations(id)`、`saveTranslations(id, tr)`、`listFulltexts() → string[]`
- CLI：`fulltext import <id> [--html f] [--url u] [--license u]`、`fulltext status [<id>]`

- [ ] 測試：`classifyLicense` 對 CC BY、CC BY-NC-ND、CC0 回 `open`；對 arXiv non-exclusive、`null` 回 `restricted`。
- [ ] 測試：`--html` 匯入 mini fixture → 寫出 `source.json`，`paper_id`、`source.url`、`license` 正確；庫裡沒有的 id → 失敗；沒有 arXiv ID 又沒給 `--html` → 錯誤訊息含 `--html`；用假 fetch 模擬兩個來源都 404 → 錯誤且不寫檔。
- [ ] 實作並通過；`.gitignore` 加入 `fulltext/`。

### Task 4: 翻譯單元、快取、agent 與翻譯工具

**Files:** Create `scripts/lib/fulltext/units.mjs`、`scripts/lib/fulltext/engines.mjs`；Modify `scripts/atlas.mjs`；Test `tests/fulltext-translate.test.mjs`

**Interfaces — Produces:**
- `units(source) → Unit[]`，`Unit = { key: string (sha1 hex), block: string, field: 'text'|'caption', text: string, placeholders: string[] }`
- `pending(id, { limit }) → { license, total, done, units: Unit[] }`（`restricted` 時 throw）
- `applyTranslations(id, items: {key, text}[], { engine }) → { saved: number, rejected: {key, reason}[] }`
- `translateWithEngine(id, { engine: 'deepl'|'openai', limit?, dryRun?, fetchImpl? }) → Promise<{ translated, rejected, chars, stopped?: string }>`
- `readerData(id) → { paper_id, title, source, license, progress:{done,total}, blocks: (Block & { zh?: {text?, caption?} })[], engines: string[] }`
- 設定（`config/local.json`）：`translation: { engine, deepl:{ formality? }, openai:{ base_url, model } }`
- CLI：`fulltext pending <id> [--limit n]`、`fulltext apply <id> <file.json>`、`fulltext translate <id> [--engine e] [--limit n] [--dry-run]`

- [ ] 測試：相同原文的段落共用一個 key；`apply` 對缺少或多出佔位符的譯文回 `rejected` 且不寫入；空字串被拒；重新匯入（一段改字）後 `pending` 只剩該段。
- [ ] 測試：`pending` 對 `restricted` 拋錯，訊息提到 `translate`。
- [ ] 測試（假 fetch）：DeepL 請求帶 `target_lang:'ZH-HANT'`、`tag_handling:'xml'`，佔位符轉成 `<x i="n"/>` 再轉回；回 456 時已翻譯的保留、`stopped` 說明額度；OpenAI 相容端點每段一次請求、去掉回覆外圍的引號或 code fence。
- [ ] 實作並通過。

### Task 5: 閱讀頁與本機服務

**Files:** Create `site/js/views/reader.js`；Modify `site/js/app.js`（路由 `^read\/([^/]+)$`）、`site/js/views/paper.js`（按鈕）、`site/styles.css`、`scripts/atlas.mjs`（`serve`）

**Interfaces — Consumes:** `readerData(id)`（Task 4）、`listFulltexts()`（Task 3）。`serve` 提供 `GET /local/fulltext/index.json → string[]` 與 `GET /local/fulltext/<id>.json → readerData(id)`，綁 `127.0.0.1`（`--host` 可改）。

- [ ] 實作版面：每列 `.pair` 為兩欄 grid、上緣對齊；`.pair:hover` 兩欄同時標亮；標題列左右對照；公式、圖、表橫跨兩欄，圖說左右對照；左側 sticky 目錄 + IntersectionObserver 標示目前章節；模式切換（並排／只看中文／只看英文）記在 `prefs`；820px 以下改為上下排列；未翻譯段落顯示「尚未翻譯」；頁首顯示進度、來源、授權、翻譯工具、「此頁只在你的電腦上可見」。
- [ ] 瀏覽器檢查（headless）：用 mini fixture 加一些譯文，桌面與手機寬度截圖；`/local/` 不存在時（模擬線上）介紹頁無按鈕、`#/read/<id>` 顯示「只在本機可用」。

### Task 6: 防護、skill、prompt、MCP、文件

**Files:** Create `.claude/skills/fulltext-translate/SKILL.md`、`prompts/fulltext-translate.md`；Modify `scripts/lib/validate.mjs`（或 build）、`mcp/server.mjs`、`mcp/selftest.mjs`、`README.md`、`AGENTS.md`、`.claude/skills/paper-atlas/SKILL.md`、`.claude/skills/find-papers/SKILL.md`、`package.json`

- [ ] `validate`：若 `git ls-files fulltext` 有輸出 → 錯誤「全文或譯文被加入 git」；測試用暫存 git repo。
- [ ] MCP 工具：`atlas_fulltext_import`、`atlas_fulltext_status`、`atlas_fulltext_pending`、`atlas_fulltext_apply`、`atlas_fulltext_translate`；selftest 檢查清單長度與 `pending` 對不存在的 id 回錯。
- [ ] skill 流程：確認 paper → import（連不到網路時請使用者存 HTML）→ status → open：agent 迴圈 pending/apply；restricted：translate（先 dry-run 告知字元數）→ 告訴使用者 `serve` 與網址 → 不 commit、不 push。
- [ ] `package.json` 的 `test` 加上 `node --test tests/`。

### Task 7: 試翻與檢查

- [ ] 匯入使用者上傳的 CoT / ReAct HTML（或在未上傳前用開放授權範本），由 agent 依 skill 翻譯部分章節，截圖檢查對照閱讀頁，修正版面問題。
- [ ] 全部測試、validate、build、MCP selftest 通過；確認 `git status` 沒有 `fulltext/`；依同步設定收尾。
