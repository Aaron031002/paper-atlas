---
name: fulltext-translate
description: 為文獻庫裡的一篇 paper 匯入全文、翻成中文，並在只限本機的對照閱讀頁左右對照顯示。當使用者說「幫我做 XX 的對照閱讀」「翻譯這篇的全文」「我想對照中英文讀這篇」「繼續翻」時使用。全文與譯文只存在這台電腦，絕不 commit、push 或放上線上網站。
---

# 全文對照閱讀

使用者用一句話提出要求，你負責把整件事做完：匯入全文、翻譯、告訴他去哪裡看。結果是一個左邊原文、右邊中文、一段對一段的閱讀頁。

以下指令都是 `node scripts/atlas.mjs <command>`；括號內是對應的 MCP 工具。

## 先記住三條規則

1. **全文與譯文只存在這台電腦。** 它們放在 `fulltext/<id>/`（已列在 `.gitignore`），只有本機的 `serve` 看得到。不要 commit、不要 push、不要複製到 `site/` 或其他會被部署的地方，也不要在對話中貼出整段譯文或原文。這個流程不改動文獻庫的資料，所以**不用**執行 `build` 或 `sync-mode` 的收尾步驟。
2. **只有開放授權的論文可以由你翻譯。** `fulltext status` 會顯示「可由 agent 翻譯」或「只能用翻譯工具翻譯」（`--json` 時是 `agent_allowed: true / false`）。只能用翻譯工具時，你不可以自己翻譯任何一段，只能用使用者設定的翻譯工具（第 4b 步）。不要用改授權、手動寫檔等方式繞過。
3. **一篇只翻一次。** 譯文以段落原文為鍵存起來；已翻過的段落不會再出現在待翻清單。中途停下沒關係，下次會從斷點繼續。

## 1. 確認是哪一篇

使用者給了 paper id 就直接用。給的是標題或簡稱時，用 `search <關鍵字>`（`atlas_search`）找到 id。找不到的話，這篇還不在文獻庫裡：問使用者要不要先用 find-papers 收錄。

## 2. 匯入全文

```bash
node scripts/atlas.mjs fulltext status <id>
```

（`atlas_fulltext_status`）已經匯入就跳到第 3 步（使用者說「繼續翻」時通常是這樣）。如果回報「還沒有匯入全文」，執行：

```bash
node scripts/atlas.mjs fulltext import <id>
```

（`atlas_fulltext_import`）它會依序嘗試 `arxiv.org/html/<arXiv ID>` 與 ar5iv，並從 arXiv 讀取授權。

**匯入失敗時：**

- **連不到 arXiv**（雲端沙箱常見）：請使用者在瀏覽器開啟 `https://arxiv.org/html/<arXiv ID>`，按 Ctrl+S（Mac 是 ⌘S），存檔類型選「網頁，僅限 HTML」，再把檔案給你。拿到後執行 `fulltext import <id> --html <檔案路徑>`。
- **這篇沒有 HTML 版**（較舊或用特殊 LaTeX 套件的論文）：目前不支援，如實告訴使用者。
- **授權顯示「查不到授權」**（ar5iv 頁面、離線匯入時常見）：到 `https://arxiv.org/abs/<arXiv ID>` 看 "view license" 連結。確認是 Creative Commons 或公有領域時，用 `--license <那個連結>` 重新匯入；確認不了就維持現狀。`--license` 只能補上查不到的授權，不能取代 arXiv 標示的授權，衝突時匯入會失敗。手動補上的授權會標示「使用者指定」。

重新匯入同一篇（例如論文改版）是安全的：沒變的段落會沿用原本的譯文。

## 3. 看狀態，決定誰來翻

再執行一次 `fulltext status <id>`，用一兩句話告訴使用者：授權、總段數、待翻字元數。

- 「可由 agent 翻譯」→ 第 4a 步，由你翻譯。使用者已經要求翻譯，直接開始，不用等他再同意。
- 「只能用翻譯工具翻譯」→ 第 4b 步。

## 4a. 由你翻譯（開放授權）

翻譯前先完整讀一遍 **`prompts/fulltext-translate.md`**（`atlas_get_prompt`，name 為 `fulltext-translate`）。裡面規定了每段的種類、佔位符怎麼放、用詞、標點，以及交回的格式。

重複以下步驟，直到 `remaining` 為 0：

1. `fulltext pending <id> --limit 15`（`atlas_fulltext_pending`）。
2. 依 prompt 翻譯這批段落：沿用 `glossary` 與 `previous` 的用詞。
3. 把 `{ "items": [...], "glossary": {...} }` 寫到系統暫存資料夾的 JSON 檔（不要寫在 repo 裡），執行 `fulltext apply <id> <檔案>`；或用 `fulltext apply <id> -` 從標準輸入傳入（`atlas_fulltext_apply`）。
4. 如果有 `rejected`，依原因修正那幾筆後只重交那幾筆。

整段應保持原文的段落（程式碼、資料樣本）用 `{ "key": "…", "keep": true }` 交回，迴圈才會結束。

一篇論文通常有一兩百段。使用者只要求部分章節時，翻到那裡就停。要停下時告訴使用者目前進度；下次說「繼續翻」，就從第 2 步的 `status` 開始，會接著翻剩下的段落，術語表也還在。

## 4b. 用翻譯工具（非開放授權）

翻譯工具會用掉使用者的額度，所以先算字元數：

```bash
node scripts/atlas.mjs fulltext translate <id> --dry-run
```

（`atlas_fulltext_translate`，`dry_run: true`）把字元數告訴使用者；用 DeepL 且有金鑰時，結果也會附上本月已用量。**使用者同意後**再執行：

```bash
node scripts/atlas.mjs fulltext translate <id>
```

- 翻譯工具與設定在 `config/local.json` 的 `translation`（這台電腦專用，不進 git）：
  - DeepL：`{ "translation": { "engine": "deepl" } }`，金鑰放在環境變數 `DEEPL_API_KEY`。
  - 本機模型或其他 OpenAI 相容端點：`{ "translation": { "engine": "openai", "openai": { "base_url": "http://localhost:11434/v1", "model": "模型名稱" } } }`，需要金鑰時放在 `OPENAI_API_KEY`。
- 指令回報沒有金鑰或模型時，照錯誤訊息教使用者設定。**不要**請使用者把金鑰貼到對話裡，也不要寫進任何檔案。
- 中途停下（`stopped`，例如額度用完、連線中斷）時，已翻好的段落都已存檔。把原因告訴使用者；處理好之後再執行一次，會從斷點繼續。
- 翻譯工具退回的段落（`rejected`，通常是佔位符遺失或 DeepL 無法處理）會被記下來，之後的執行會跳過，避免重複計費。把段數告訴使用者；他想再試時加 `--retry-rejected`（`retry_rejected: true`），或換另一個翻譯工具（`--engine`）。

## 5. 告訴使用者去哪裡看

請使用者在專案資料夾執行：

```bash
node scripts/atlas.mjs serve
```

然後開啟 `http://localhost:4173/#/read/<id>`。也可以從這篇的介紹頁點「對照閱讀」按鈕進去；這個按鈕只在本機預覽時出現。你就在使用者的電腦上執行、而且他要你幫忙開時，可以在背景啟動 `serve`，並告訴他關掉的方法。

回報時說明：已翻譯幾段、共幾段，用了哪個翻譯方式，有沒有被退回的段落。**不要**在對話中貼出整段譯文。

## 不可以做的事

- 不可以自己翻譯「只能用翻譯工具翻譯」的論文，即使使用者要求也不行。說明原因，並提供翻譯工具這個選項。
- 不可以 commit、push 或部署 `fulltext/` 裡的任何東西。`fulltext/` 已列在 `.gitignore`；萬一被強制加入 git，`validate` 與 `build` 都會失敗。但 GitHub 上的 CI 是在 push 之後才執行，那時全文已經公開了，所以一定要在 commit 之前就擋住，不能只靠 CI。
- 不可以用 `serve --host 0.0.0.0` 或其他方式讓別人連進來看，除非使用者明確要求並了解後果。
- 不可以把 API 金鑰寫進檔案或要求使用者貼在對話中。
